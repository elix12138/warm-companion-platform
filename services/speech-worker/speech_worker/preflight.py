from __future__ import annotations

import contextlib
import importlib
import importlib.metadata
import io
import os
import platform
import shutil
import sys
import tempfile
from pathlib import Path
from typing import Any, Callable

ASR_MODEL_ENV = "SPEECH_FUNASR_MODEL"
TTS_MODEL_ENV = "SPEECH_COSYVOICE_MODEL"
_MINIMUM_OUTPUT_BYTES = 64 * 1024 * 1024
_DEPENDENCIES = {
    "asr": {"funasr": "funasr", "torch": "torch"},
    "tts": {
        "torch": "torch",
        "torchaudio": "torchaudio",
        "cosyvoice": "cosyvoice.cli.cosyvoice",
    },
}


def set_offline_environment() -> None:
    os.environ.update({
        "HF_HUB_OFFLINE": "1",
        "TRANSFORMERS_OFFLINE": "1",
        "HF_DATASETS_OFFLINE": "1",
        "MODELSCOPE_OFFLINE": "1",
        "HF_HUB_DISABLE_TELEMETRY": "1",
        "HF_HUB_DISABLE_IMPLICIT_TOKEN": "1",
        "DO_NOT_TRACK": "1",
    })


def _short_error(error: BaseException) -> str:
    text = str(error).replace("\r", " ").replace("\n", " ").strip()
    return f"{type(error).__name__}: {text[:500]}"


def _python_check(kind: str, version_info: tuple[int, int, int]) -> dict[str, Any]:
    major, minor, _ = version_info
    if kind == "tts":
        ok = major == 3 and minor == 10
        required = "3.10.x"
    else:
        ok = major == 3 and minor >= 10
        required = ">=3.10,<4"
    return {"ok": ok, "version": platform.python_version(), "required": required}


def _check_model(kind: str, model: Path | str | None) -> tuple[dict[str, Any], Path | None]:
    if model is None or not str(model).strip():
        variable = ASR_MODEL_ENV if kind == "asr" else TTS_MODEL_ENV
        return {"ok": False, "path": None, "error": f"未配置 {variable}"}, None
    candidate = Path(model)
    if not candidate.is_absolute():
        return {
            "ok": False,
            "path": str(candidate),
            "error": "模型必须是本地绝对目录，禁止模型名称或远程标识",
        }, None
    try:
        resolved = candidate.resolve(strict=True)
        if not resolved.is_dir():
            raise ValueError("模型路径不是目录")
        return {"ok": True, "path": str(resolved), "localFilesOnly": True}, resolved
    except (OSError, ValueError) as error:
        return {"ok": False, "path": str(candidate), "error": _short_error(error)}, None


def _import_dependencies(
    kind: str,
    configured: bool,
    importer: Callable[[str], Any],
) -> tuple[dict[str, Any], dict[str, Any], list[str]]:
    dependencies: dict[str, Any] = {}
    modules: dict[str, Any] = {}
    errors: list[str] = []
    if not configured:
        return dependencies, modules, errors
    for name, module_name in _DEPENDENCIES[kind].items():
        try:
            with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
                module = importer(module_name)
            modules[name] = module
            version = getattr(module, "__version__", None)
            if version is None:
                try:
                    version = importlib.metadata.version(name)
                except importlib.metadata.PackageNotFoundError:
                    version = "unknown"
            dependencies[name] = {"ok": True, "version": str(version)}
        except Exception as error:
            dependencies[name] = {"ok": False, "error": _short_error(error)}
            errors.append(f"依赖 {name} 不可用：{_short_error(error)}")
    return dependencies, modules, errors


def _resolve_device(
    requested: str, modules: dict[str, Any]
) -> tuple[str | None, dict[str, Any], list[str]]:
    errors: list[str] = []
    torch = modules.get("torch")
    cuda_available = False
    cuda_error: str | None = None
    if torch is not None and requested != "cpu":
        try:
            cuda_available = bool(torch.cuda.is_available())
        except Exception as error:
            cuda_error = _short_error(error)
    if requested == "cuda" and not cuda_available:
        errors.append(cuda_error or "device=cuda，但 torch.cuda.is_available() 为 false")
    resolved = "cuda" if cuda_available and requested in ("auto", "cuda") else "cpu"
    if requested != "auto" and resolved != requested:
        resolved = None
    check = {
        "requested": requested,
        "resolved": resolved,
        "cudaAvailable": cuda_available,
    }
    if cuda_error:
        check["cudaError"] = cuda_error
    return resolved, check, errors


def _check_resources(output_dir: Path | None) -> tuple[dict[str, Any] | None, list[str]]:
    if output_dir is None:
        return None, []
    errors: list[str] = []
    try:
        free_bytes = shutil.disk_usage(output_dir).free
        check: dict[str, Any] = {
            "ok": free_bytes >= _MINIMUM_OUTPUT_BYTES,
            "freeBytes": free_bytes,
            "requiredFreeBytes": _MINIMUM_OUTPUT_BYTES,
            "writable": False,
        }
        if not check["ok"]:
            errors.append("任务目录可用磁盘不足 64 MiB")
        descriptor, temporary_name = tempfile.mkstemp(prefix=".preflight-", dir=output_dir)
        try:
            os.write(descriptor, b"0")
            os.fsync(descriptor)
        finally:
            os.close(descriptor)
            Path(temporary_name).unlink(missing_ok=True)
        check["writable"] = True
        check["ok"] = check["ok"] and check["writable"]
        return check, errors
    except OSError as error:
        return {"ok": False, "error": _short_error(error)}, errors + [
            f"任务目录不可写或资源检查失败：{_short_error(error)}"
        ]


def run_preflight(
    kind: str,
    model: Path | str | None,
    *,
    device: str = "auto",
    output_dir: Path | None = None,
    importer: Callable[[str], Any] = importlib.import_module,
    version_info: tuple[int, int, int] | None = None,
) -> dict[str, Any]:
    if kind not in _DEPENDENCIES:
        raise ValueError("kind 只允许 asr 或 tts")
    if device not in {"auto", "cpu", "cuda"}:
        raise ValueError("device 只允许 auto、cpu 或 cuda")
    current_version = version_info or (
        sys.version_info.major,
        sys.version_info.minor,
        sys.version_info.micro,
    )
    python = _python_check(kind, current_version)
    model_check, resolved_model = _check_model(kind, model)
    configured = model is not None and bool(str(model).strip())
    dependencies, modules, dependency_errors = _import_dependencies(kind, configured, importer)
    resolved_device, device_check, device_errors = _resolve_device(device, modules)
    resources, resource_errors = _check_resources(output_dir)

    errors: list[str] = []
    if not python["ok"]:
        errors.append(f"Python {platform.python_version()} 不满足 {kind} 要求 {python['required']}")
    if not model_check["ok"]:
        errors.append(model_check["error"])
    errors.extend(dependency_errors)
    errors.extend(device_errors)
    errors.extend(resource_errors)
    ready = not errors
    return {
        "status": "ready" if ready else "blocked",
        "ready": ready,
        "model": str(resolved_model) if resolved_model is not None else model_check["path"],
        "modelCheck": model_check,
        "python": python,
        "dependencies": dependencies,
        "requestedDevice": device,
        "device": resolved_device,
        "deviceCheck": device_check,
        "resources": resources,
        "errors": errors,
        "offline": True,
    }


def preflight_report(
    *,
    environ: dict[str, str] | None = None,
    importer: Callable[[str], Any] = importlib.import_module,
    version_info: tuple[int, int, int] | None = None,
) -> dict[str, Any]:
    environ = os.environ if environ is None else environ
    return {
        "schemaVersion": 1,
        "offline": True,
        "asr": run_preflight(
            "asr",
            environ.get(ASR_MODEL_ENV),
            importer=importer,
            version_info=version_info,
        ),
        "tts": run_preflight(
            "tts",
            environ.get(TTS_MODEL_ENV),
            importer=importer,
            version_info=version_info,
        ),
    }
