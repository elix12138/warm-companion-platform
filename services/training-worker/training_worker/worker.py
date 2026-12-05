from __future__ import annotations

import os
import signal
import sys
from pathlib import Path
from typing import Any

from .cancellation import CancellationToken, TrainingInterrupted
from .contract import TrainingTask, TaskValidationError, parse_task, read_task_document, rejected_task_identity
from .io_utils import atomic_write_json, sha256_file
from .preflight import run_preflight
from .qlora import run_qlora
from .state import WorkerState

EXIT_SUCCEEDED = 0
EXIT_FAILED = 1
EXIT_BLOCKED = 2
EXIT_INTERRUPTED = 130


def _offline_environment() -> None:
    os.environ.update({
        "HF_HUB_OFFLINE": "1",
        "TRANSFORMERS_OFFLINE": "1",
        "HF_DATASETS_OFFLINE": "1",
        "HF_HUB_DISABLE_TELEMETRY": "1",
        "HF_HUB_DISABLE_IMPLICIT_TOKEN": "1",
        "DO_NOT_TRACK": "1",
        "TOKENIZERS_PARALLELISM": "false",
    })


def _result(
    job_id: str,
    status: str,
    error: str | None,
    preflight: dict[str, Any] | None,
    recoverable: bool,
    outcome: dict[str, Any] | None = None,
) -> dict[str, Any]:
    outcome = {} if outcome is None else outcome
    return {
        "schemaVersion": 1,
        "jobId": job_id,
        "status": status,
        "error": error,
        "preflight": preflight,
        "recoverable": recoverable,
        "baseModelDigest": outcome.get("baseModelDigest"),
        "candidateTag": outcome.get("candidateTag"),
        "artifactPath": outcome.get("artifactPath"),
        "artifactSha256": outcome.get("artifactSha256"),
        "modelfilePath": outcome.get("modelfilePath"),
        "modelfileSha256": outcome.get("modelfileSha256"),
        "metrics": outcome.get("metrics", {}),
    }


def _write_result(task: TrainingTask, result: dict[str, Any]) -> None:
    atomic_write_json(task.result_path, result)


def execute_task(task: TrainingTask, token: CancellationToken | None = None) -> int:
    _offline_environment()
    token = CancellationToken() if token is None else token
    state = WorkerState(task)
    preflight: dict[str, Any] | None = None
    try:
        state.save("preflight", True)
        token.raise_if_cancelled()
        if not task.dataset_version["train"]:
            error = "训练集为空，未执行训练，拒绝生成候选"
            state.save("failed", False, error)
            _write_result(task, _result(task.job_id, "failed", error, None, False))
            print(error, file=sys.stderr, flush=True)
            return EXIT_FAILED

        print("开始离线 preflight；不会自动安装依赖或下载模型", flush=True)
        preflight = run_preflight(task)
        token.raise_if_cancelled()
        if not preflight["ok"]:
            error = "；".join(preflight["errors"]) or "训练 preflight 未通过"
            state.save("blocked", True, error)
            _write_result(task, _result(task.job_id, "blocked", error, preflight, True))
            print(f"训练已阻塞：{error}", file=sys.stderr, flush=True)
            return EXIT_BLOCKED

        token.raise_if_cancelled()
        outcome = run_qlora(task, state, token, preflight)
        token.raise_if_cancelled()
        required = ("artifactPath", "artifactSha256", "modelfilePath", "modelfileSha256")
        if any(not outcome.get(key) for key in required) or outcome.get("candidateTag") != task.candidate_tag:
            raise RuntimeError("真实训练未返回完整制品，拒绝声明成功")
        artifact_path = task.output_dir / "candidate.gguf"
        modelfile_path = task.output_dir / "Modelfile"
        if outcome["artifactPath"] != str(artifact_path) or outcome["modelfilePath"] != str(modelfile_path):
            raise RuntimeError("训练制品路径不匹配任务目录")
        if not artifact_path.is_file() or not modelfile_path.is_file():
            raise RuntimeError("训练声明的 GGUF 或 Modelfile 不存在")
        with artifact_path.open("rb") as artifact_handle:
            if artifact_handle.read(4) != b"GGUF":
                raise RuntimeError("训练产物没有有效 GGUF 文件头")
        if sha256_file(artifact_path) != outcome["artifactSha256"]:
            raise RuntimeError("GGUF 实际 SHA-256 与训练返回不一致")
        if sha256_file(modelfile_path) != outcome["modelfileSha256"]:
            raise RuntimeError("Modelfile 实际 SHA-256 与训练返回不一致")
        if not isinstance(outcome.get("metrics"), dict):
            raise RuntimeError("训练指标无效")
        state.save("succeeded", False)
        _write_result(task, _result(task.job_id, "succeeded", None, preflight, False, outcome))
        print("真实 QLoRA 训练与 GGUF 导出完成", flush=True)
        return EXIT_SUCCEEDED
    except TrainingInterrupted as error:
        message = str(error) or token.reason
        try:
            state.save("interrupted", True, message)
            _write_result(task, _result(task.job_id, "failed", message, preflight, True))
        except OSError as write_error:
            print(f"中断结果写入失败：{write_error}", file=sys.stderr, flush=True)
        print(message, file=sys.stderr, flush=True)
        return EXIT_INTERRUPTED
    except Exception as error:
        message = f"{type(error).__name__}: {str(error)[:1800]}"
        try:
            state.save("failed", True, message)
            _write_result(task, _result(task.job_id, "failed", message, preflight, True))
        except OSError as write_error:
            print(f"失败结果写入失败：{write_error}", file=sys.stderr, flush=True)
        print(f"训练失败：{message}", file=sys.stderr, flush=True)
        return EXIT_FAILED


def _install_signal_handlers(token: CancellationToken) -> dict[int, Any]:
    previous: dict[int, Any] = {}
    signals = [signal.SIGINT, signal.SIGTERM]
    if hasattr(signal, "SIGBREAK"):
        signals.append(signal.SIGBREAK)
    for signum in signals:
        previous[signum] = signal.getsignal(signum)

        def handle(received: int, _frame: Any) -> None:
            token.request(f"收到信号 {received}，训练已中断；可从最近检查点恢复")

        signal.signal(signum, handle)
    return previous


def main(task_path_value: str) -> int:
    _offline_environment()
    task_path = Path(task_path_value).expanduser()
    document = None
    try:
        if not task_path.is_absolute():
            raise TaskValidationError("--task 必须是 task.json 的绝对路径")
        task_path = task_path.resolve(strict=False)
        document = read_task_document(task_path)
        task = parse_task(document, task_path)
    except (TaskValidationError, OSError) as error:
        message = f"任务契约校验失败：{error}"
        identity = rejected_task_identity(document, task_path)
        if identity is not None:
            job_id, result_path = identity
            try:
                atomic_write_json(result_path, _result(job_id, "failed", message, None, False))
            except OSError as write_error:
                print(f"非法任务结果写入失败：{write_error}", file=sys.stderr, flush=True)
        print(message, file=sys.stderr, flush=True)
        return EXIT_FAILED

    token = CancellationToken()
    try:
        previous = _install_signal_handlers(token)
    except ValueError:
        previous = {}
    try:
        return execute_task(task, token)
    finally:
        for signum, handler in previous.items():
            signal.signal(signum, handler)
