from __future__ import annotations

import contextlib
import io
import json
import os
import re
import sys
import tempfile
import time
from pathlib import Path
from typing import Any, Callable

from .contract import (
    AudioInfo,
    SpeechTask,
    TaskValidationError,
    parse_task,
    read_task_document,
    read_wav_metadata,
    rejected_task_identity,
)
from .io_utils import atomic_write_json
from .preflight import run_preflight, set_offline_environment
from .runners import run_asr, run_tts

EXIT_SUCCEEDED = 0
EXIT_FAILED = 1
EXIT_BLOCKED = 2
_SHA256_RE = re.compile(r"^[a-f0-9]{64}$")
_MAX_RESULT_BYTES = 26 * 1024 * 1024

AsrRunner = Callable[[SpeechTask, str], str]
TtsRunner = Callable[[SpeechTask, str, Path], None]
PreflightRunner = Callable[..., dict[str, Any]]


def _short_error(error: BaseException) -> str:
    text = str(error).replace("\r", " ").replace("\n", " ").strip()
    return f"{type(error).__name__}: {text[:1800]}"


def _base_result(
    task: SpeechTask,
    status: str,
    error: str | None,
    preflight: dict[str, Any] | None,
) -> dict[str, Any]:
    result: dict[str, Any] = {
        "schemaVersion": 1,
        "artifactId": task.artifact_id,
        "kind": task.kind,
        "status": status,
        "error": error,
        "model": str(task.model),
        "requestedDevice": task.device,
        "device": preflight.get("device") if preflight else None,
        "taskFingerprint": task.fingerprint,
        "preflight": preflight,
        "audioHash": None,
        "durationMs": None,
        "latencyMs": None,
    }
    if task.kind == "asr":
        result["transcript"] = None
    else:
        result["outputAudioPath"] = None
    return result


def _rejected_result(artifact_id: str, kind: str | None, error: str) -> dict[str, Any]:
    return {
        "schemaVersion": 1,
        "artifactId": artifact_id,
        "kind": kind,
        "status": "failed",
        "error": error,
        "audioHash": None,
        "durationMs": None,
        "latencyMs": None,
    }


def _common_success_result(task: SpeechTask, result: Any) -> bool:
    if not isinstance(result, dict):
        return False
    if (
        result.get("schemaVersion") != 1
        or result.get("status") != "succeeded"
        or result.get("artifactId") != task.artifact_id
        or result.get("kind") != task.kind
        or result.get("taskFingerprint") != task.fingerprint
        or result.get("model") != str(task.model)
        or result.get("device") not in {"cpu", "cuda"}
        or result.get("error") is not None
    ):
        return False
    latency = result.get("latencyMs")
    return type(latency) is int and latency >= 0


def _valid_asr_result(task: SpeechTask, result: dict[str, Any]) -> bool:
    if task.input_audio is None or not isinstance(result.get("transcript"), str):
        return False
    return (
        result.get("audioHash") == task.input_audio.audio_hash
        and result.get("durationMs") == task.input_audio.duration_ms
    )


def _valid_tts_result(task: SpeechTask, result: dict[str, Any]) -> bool:
    if task.output_audio_path is None:
        return False
    audio_hash = result.get("audioHash")
    if (
        not isinstance(audio_hash, str)
        or not _SHA256_RE.fullmatch(audio_hash)
        or result.get("outputAudioPath") != str(task.output_audio_path)
    ):
        return False
    output = read_wav_metadata(
        task.output_audio_path, "既有 outputAudioPath", input_limits=False
    )
    return (
        output.audio_hash == audio_hash
        and result.get("durationMs") == output.duration_ms
    )


def reusable_success_result(task: SpeechTask) -> dict[str, Any] | None:
    try:
        if task.result_path.is_symlink() or task.result_path.stat().st_size > _MAX_RESULT_BYTES:
            return None
        result = json.loads(task.result_path.read_text(encoding="utf-8"))
        if not _common_success_result(task, result):
            return None
        if task.kind == "asr" and _valid_asr_result(task, result):
            return result
        if task.kind == "tts" and _valid_tts_result(task, result):
            return result
    except (OSError, UnicodeError, ValueError, TypeError, KeyError):
        return None
    return None


def _blocked_error(preflight: dict[str, Any]) -> str:
    errors = preflight.get("errors")
    if isinstance(errors, list):
        message = "；".join(str(item) for item in errors if str(item).strip())
        if message:
            return message
    return f"{preflight.get('status', 'unknown')}：语音 preflight 未通过"


def _temporary_audio_path(task: SpeechTask) -> Path:
    descriptor, name = tempfile.mkstemp(
        prefix=".speech.", suffix=".wav", dir=task.output_dir
    )
    os.close(descriptor)
    return Path(name)


def execute_task(
    task: SpeechTask,
    *,
    asr_runner: AsrRunner | None = None,
    tts_runner: TtsRunner | None = None,
    preflight_runner: PreflightRunner | None = None,
) -> int:
    if reusable_success_result(task) is not None:
        return EXIT_SUCCEEDED

    set_offline_environment()
    if task.device == "cpu":
        # CosyVoice 按 CUDA 可见性选择设备；必须在该进程导入 torch 前设置。
        os.environ["CUDA_VISIBLE_DEVICES"] = ""
    preflight: dict[str, Any] | None = None
    try:
        checker = preflight_runner or run_preflight
        preflight = checker(
            task.kind,
            task.model,
            device=task.device,
            output_dir=task.output_dir,
        )
        device = preflight.get("device")
        if preflight.get("status") != "ready" or device not in {"cpu", "cuda"}:
            error = _blocked_error(preflight)
            if device not in {"cpu", "cuda"}:
                error = f"{error}；未解析出实际推理设备"
            atomic_write_json(
                task.result_path,
                _base_result(task, "blocked", error, preflight),
            )
            return EXIT_BLOCKED

        started = time.monotonic()
        if task.kind == "asr":
            if task.input_audio is None:
                raise RuntimeError("ASR 任务缺少已校验输入音频")
            runner = asr_runner or run_asr
            transcript = runner(task, device)
            if not isinstance(transcript, str):
                raise RuntimeError("真实 ASR runner 未返回字符串 transcript")
            latency_ms = int(round((time.monotonic() - started) * 1000))
            outcome = {
                "transcript": transcript,
                "audioHash": task.input_audio.audio_hash,
                "durationMs": task.input_audio.duration_ms,
                "latencyMs": latency_ms,
            }
        else:
            if task.output_audio_path is None:
                raise RuntimeError("TTS 任务缺少输出路径")
            runner = tts_runner or run_tts
            temporary = _temporary_audio_path(task)
            try:
                runner(task, device, temporary)
                output: AudioInfo = read_wav_metadata(
                    temporary, "CosyVoice 临时输出", input_limits=False
                )
                if task.output_audio_path.is_symlink():
                    raise RuntimeError("outputAudioPath 不允许是符号链接")
                os.replace(temporary, task.output_audio_path)
            finally:
                temporary.unlink(missing_ok=True)
            latency_ms = int(round((time.monotonic() - started) * 1000))
            outcome = {
                "outputAudioPath": str(task.output_audio_path),
                "audioHash": output.audio_hash,
                "durationMs": output.duration_ms,
                "latencyMs": latency_ms,
            }

        result = _base_result(task, "succeeded", None, preflight)
        result.update(outcome)
        result["device"] = device
        atomic_write_json(task.result_path, result)
        return EXIT_SUCCEEDED
    except Exception as error:
        message = _short_error(error)
        try:
            atomic_write_json(
                task.result_path,
                _base_result(task, "failed", message, preflight),
            )
        except OSError as write_error:
            print(f"失败结果写入失败：{write_error}", file=sys.stderr, flush=True)
        return EXIT_FAILED


def _read_result_for_stdout(task: SpeechTask) -> dict[str, Any]:
    return json.loads(task.result_path.read_text(encoding="utf-8"))


def _emit_json(value: dict[str, Any]) -> None:
    print(
        json.dumps(value, ensure_ascii=False, allow_nan=False, separators=(",", ":")),
        flush=True,
    )


def main(task_path_value: str) -> int:
    set_offline_environment()
    task_path = Path(task_path_value).expanduser()
    document = None
    try:
        task_path = task_path.resolve(strict=False)
        document = read_task_document(task_path)
        task = parse_task(document, task_path)
    except (TaskValidationError, OSError) as error:
        message = f"任务契约校验失败：{_short_error(error)}"
        identity = rejected_task_identity(document, task_path)
        payload: dict[str, Any] = {
            "schemaVersion": 1,
            "status": "failed",
            "error": message,
        }
        if identity is not None:
            artifact_id, kind, result_path = identity
            payload = _rejected_result(artifact_id, kind, message)
            try:
                atomic_write_json(result_path, payload)
            except OSError as write_error:
                print(f"非法任务结果写入失败：{write_error}", file=sys.stderr, flush=True)
        _emit_json(payload)
        return EXIT_FAILED

    # 第三方库不得向 stdout 写日志；stdout 仅输出最终 result JSON。
    with contextlib.redirect_stdout(io.StringIO()):
        code = execute_task(task)
    try:
        payload = _read_result_for_stdout(task)
    except (OSError, ValueError) as error:
        message = f"worker 未生成可读取的 result.json：{_short_error(error)}"
        payload = _rejected_result(task.artifact_id, task.kind, message)
        code = EXIT_FAILED
    _emit_json(payload)
    return code
