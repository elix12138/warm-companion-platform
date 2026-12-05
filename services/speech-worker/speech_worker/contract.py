from __future__ import annotations

import hashlib
import json
import re
import stat
import wave
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from .io_utils import sha256_file

SCHEMA_VERSION = 1
MAX_TASK_BYTES = 1024 * 1024
MAX_AUDIO_BYTES = 25 * 1024 * 1024
MIN_AUDIO_SECONDS = 1.0
MAX_AUDIO_SECONDS = 120.0
_ARTIFACT_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$")
_COMMON_FIELDS = {
    "schemaVersion",
    "artifactId",
    "kind",
    "outputDir",
    "resultPath",
    "model",
    "device",
}
_KIND_FIELDS = {
    "asr": {"inputAudioPath"},
    "tts": {"referenceAudioPath", "referenceText", "text", "outputAudioPath"},
}
_DEVICES = {"auto", "cpu", "cuda"}


class TaskValidationError(ValueError):
    pass


@dataclass(frozen=True)
class AudioInfo:
    path: Path
    audio_hash: str
    duration_ms: int
    sample_rate: int
    channels: int
    sample_width: int
    size_bytes: int


@dataclass(frozen=True)
class SpeechTask:
    artifact_id: str
    kind: str
    output_dir: Path
    result_path: Path
    model: Path
    device: str
    fingerprint: str
    input_audio: AudioInfo | None = None
    reference_audio: AudioInfo | None = None
    reference_text: str | None = None
    text: str | None = None
    output_audio_path: Path | None = None


def _reject_constant(value: str) -> None:
    raise TaskValidationError(f"JSON 不允许非有限数值：{value}")


def _unique_object(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
    value: dict[str, Any] = {}
    for key, item in pairs:
        if key in value:
            raise TaskValidationError(f"JSON 存在重复字段：{key}")
        value[key] = item
    return value


def read_task_document(task_path: Path) -> dict[str, Any]:
    if task_path.name != "task.json" or task_path.is_symlink():
        raise TaskValidationError("任务文件必须是名为 task.json 的普通文件")
    try:
        resolved = task_path.resolve(strict=True)
        mode = resolved.stat().st_mode
        if not stat.S_ISREG(mode) or resolved.stat().st_size > MAX_TASK_BYTES:
            raise TaskValidationError("任务文件不存在、不是普通文件或超过 1 MiB")
        raw = resolved.read_bytes()
    except TaskValidationError:
        raise
    except OSError as error:
        raise TaskValidationError(f"无法读取任务文件：{error}") from error
    try:
        document = json.loads(
            raw.decode("utf-8"),
            object_pairs_hook=_unique_object,
            parse_constant=_reject_constant,
        )
    except (UnicodeDecodeError, json.JSONDecodeError) as error:
        raise TaskValidationError(f"任务 JSON 无效：{error}") from error
    if not isinstance(document, dict):
        raise TaskValidationError("任务 JSON 顶层必须是对象")
    return document


def _object(value: Any, fields: set[str], path: str) -> dict[str, Any]:
    if not isinstance(value, dict):
        raise TaskValidationError(f"{path} 必须是对象")
    missing = sorted(fields - value.keys())
    unknown = sorted(value.keys() - fields)
    if missing:
        raise TaskValidationError(f"{path} 缺少字段：{', '.join(missing)}")
    if unknown:
        raise TaskValidationError(f"{path} 含非法字段：{', '.join(unknown)}")
    return value


def _string(value: Any, field: str, maximum: int) -> str:
    if not isinstance(value, str) or not value or len(value) > maximum or "\x00" in value:
        raise TaskValidationError(f"{field} 字符串长度或内容无效")
    return value


def _text(value: Any, field: str) -> str:
    result = _string(value, field, MAX_TASK_BYTES)
    if not result.strip():
        raise TaskValidationError(f"{field} 不能只包含空白字符")
    return result


def _absolute_path(value: Any, field: str) -> Path:
    text = _string(value, field, 4096)
    path = Path(text)
    if not path.is_absolute():
        raise TaskValidationError(f"{field} 必须是绝对路径")
    return path


def _ordinary_file(path: Path, field: str) -> Path:
    if path.is_symlink():
        raise TaskValidationError(f"{field} 不允许是符号链接")
    try:
        resolved = path.resolve(strict=True)
        if not stat.S_ISREG(resolved.stat().st_mode):
            raise TaskValidationError(f"{field} 必须是普通文件")
        return resolved
    except TaskValidationError:
        raise
    except OSError as error:
        raise TaskValidationError(f"{field} 不是可读取的普通文件：{error}") from error


def read_wav_metadata(path: Path, field: str, *, input_limits: bool = True) -> AudioInfo:
    resolved = _ordinary_file(path, field)
    if resolved.suffix.lower() != ".wav":
        raise TaskValidationError(f"{field} 只允许 WAV 文件")
    try:
        size_bytes = resolved.stat().st_size
        if input_limits and size_bytes > MAX_AUDIO_BYTES:
            raise TaskValidationError(f"{field} 超过 25 MiB")
        with wave.open(str(resolved), "rb") as handle:
            channels = handle.getnchannels()
            sample_width = handle.getsampwidth()
            sample_rate = handle.getframerate()
            frame_count = handle.getnframes()
            compression = handle.getcomptype()
        if compression != "NONE" or channels < 1 or sample_rate < 1:
            raise TaskValidationError(f"{field} 必须是未压缩 PCM WAV")
        if sample_width not in (1, 2, 3, 4) or frame_count < 1:
            raise TaskValidationError(f"{field} PCM 位宽或帧数无效")
        duration_seconds = frame_count / sample_rate
        if input_limits and not MIN_AUDIO_SECONDS <= duration_seconds <= MAX_AUDIO_SECONDS:
            raise TaskValidationError(f"{field} PCM WAV 时长必须在 1–120 秒内")
        return AudioInfo(
            path=resolved,
            audio_hash=sha256_file(resolved),
            duration_ms=int(round(duration_seconds * 1000)),
            sample_rate=sample_rate,
            channels=channels,
            sample_width=sample_width,
            size_bytes=size_bytes,
        )
    except TaskValidationError:
        raise
    except (OSError, EOFError, wave.Error) as error:
        raise TaskValidationError(f"{field} 不是有效的 PCM WAV：{error}") from error


def _validate_task_location(
    document: dict[str, Any], task_path: Path, artifact_id: str
) -> tuple[Path, Path]:
    try:
        if task_path.name != "task.json" or task_path.is_symlink():
            raise TaskValidationError("task.json 必须是任务目录中的普通文件")
        resolved_task = task_path.resolve(strict=True)
        if not stat.S_ISREG(resolved_task.stat().st_mode):
            raise TaskValidationError("task.json 必须是普通文件")
        output_input = _absolute_path(document.get("outputDir"), "outputDir")
        result_input = _absolute_path(document.get("resultPath"), "resultPath")
        output_dir = output_input.resolve(strict=True)
        if not output_dir.is_dir() or output_dir.name != artifact_id:
            raise TaskValidationError("outputDir 必须是以 artifactId 命名的现有目录")
        if output_dir != resolved_task.parent:
            raise TaskValidationError("task.json 与 outputDir 必须位于同一任务目录")
        if result_input.name != "result.json":
            raise TaskValidationError("resultPath 文件名必须是 result.json")
        if result_input.is_symlink():
            raise TaskValidationError("resultPath 不允许是符号链接")
        result_path = result_input.resolve(strict=False)
        if result_path.parent != output_dir:
            raise TaskValidationError("resultPath 路径逃逸或不是任务目录直接子文件")
        if result_path.exists() and not stat.S_ISREG(result_path.stat().st_mode):
            raise TaskValidationError("resultPath 必须指向普通文件")
        return output_dir, result_path
    except TaskValidationError:
        raise
    except OSError as error:
        raise TaskValidationError(f"任务路径无效：{error}") from error


def _validate_output_audio(value: Any, output_dir: Path) -> Path:
    output_input = _absolute_path(value, "outputAudioPath")
    if output_input.name != "speech.wav":
        raise TaskValidationError("outputAudioPath 文件名必须是 speech.wav")
    if output_input.is_symlink():
        raise TaskValidationError("outputAudioPath 不允许是符号链接")
    try:
        output_path = output_input.resolve(strict=False)
        if output_path.parent != output_dir:
            raise TaskValidationError("outputAudioPath 必须位于 outputDir 且不能逃逸")
        if output_path.exists() and not stat.S_ISREG(output_path.stat().st_mode):
            raise TaskValidationError("outputAudioPath 必须指向普通文件")
        return output_path
    except TaskValidationError:
        raise
    except OSError as error:
        raise TaskValidationError(f"outputAudioPath 无效：{error}") from error


def parse_task(document: dict[str, Any], task_path: Path) -> SpeechTask:
    if not isinstance(document, dict):
        raise TaskValidationError("task 必须是对象")
    kind = document.get("kind")
    if kind not in _KIND_FIELDS:
        raise TaskValidationError("kind 只允许 asr 或 tts")
    item = _object(document, _COMMON_FIELDS | _KIND_FIELDS[kind], "task")
    if type(item["schemaVersion"]) is not int or item["schemaVersion"] != SCHEMA_VERSION:
        raise TaskValidationError("schemaVersion 必须为 1")
    artifact_id = _string(item["artifactId"], "artifactId", 128)
    if not _ARTIFACT_ID_RE.fullmatch(artifact_id):
        raise TaskValidationError("artifactId 含非法字符")
    device = item["device"]
    if device not in _DEVICES:
        raise TaskValidationError("device 只允许 auto、cpu 或 cuda")
    output_dir, result_path = _validate_task_location(item, task_path, artifact_id)
    model = _absolute_path(item["model"], "model").resolve(strict=False)

    input_audio: AudioInfo | None = None
    reference_audio: AudioInfo | None = None
    reference_text: str | None = None
    text: str | None = None
    output_audio_path: Path | None = None
    canonical: dict[str, Any] = {
        "schemaVersion": SCHEMA_VERSION,
        "artifactId": artifact_id,
        "kind": kind,
        "outputDir": str(output_dir),
        "resultPath": str(result_path),
        "model": str(model),
        "device": device,
    }
    if kind == "asr":
        input_path = _absolute_path(item["inputAudioPath"], "inputAudioPath")
        input_audio = read_wav_metadata(input_path, "inputAudioPath")
        canonical.update({
            "inputAudioPath": str(input_audio.path),
            "inputAudioHash": input_audio.audio_hash,
        })
    else:
        reference_path = _absolute_path(item["referenceAudioPath"], "referenceAudioPath")
        reference_audio = read_wav_metadata(reference_path, "referenceAudioPath")
        if reference_audio.sample_rate != 16000:
            raise TaskValidationError("referenceAudioPath 必须是 16 kHz PCM WAV")
        reference_text = _text(item["referenceText"], "referenceText")
        text = _text(item["text"], "text")
        output_audio_path = _validate_output_audio(item["outputAudioPath"], output_dir)
        canonical.update({
            "referenceAudioPath": str(reference_audio.path),
            "referenceAudioHash": reference_audio.audio_hash,
            "referenceText": reference_text,
            "text": text,
            "outputAudioPath": str(output_audio_path),
        })

    fingerprint = hashlib.sha256(
        json.dumps(
            canonical,
            ensure_ascii=False,
            sort_keys=True,
            separators=(",", ":"),
            allow_nan=False,
        ).encode("utf-8")
    ).hexdigest()
    return SpeechTask(
        artifact_id=artifact_id,
        kind=kind,
        output_dir=output_dir,
        result_path=result_path,
        model=model,
        device=device,
        fingerprint=fingerprint,
        input_audio=input_audio,
        reference_audio=reference_audio,
        reference_text=reference_text,
        text=text,
        output_audio_path=output_audio_path,
    )


def rejected_task_identity(
    document: Any, task_path: Path
) -> tuple[str, str | None, Path] | None:
    """仅在任务目录和 result.json 可安全定位时为非法任务写结果。"""
    if not isinstance(document, dict) or not isinstance(document.get("artifactId"), str):
        return None
    artifact_id = document["artifactId"]
    if not _ARTIFACT_ID_RE.fullmatch(artifact_id):
        return None
    try:
        _, result_path = _validate_task_location(document, task_path, artifact_id)
    except (TaskValidationError, OSError):
        return None
    kind = document.get("kind") if document.get("kind") in _KIND_FIELDS else None
    return artifact_id, kind, result_path
