from __future__ import annotations

import importlib
import importlib.metadata
import json
import os
import platform
import shutil
from pathlib import Path
from typing import Any, Callable

from .contract import TrainingTask
from .io_utils import sha256_file

REQUIRED_MODULES = ("torch", "transformers", "peft", "trl", "datasets", "accelerate", "bitsandbytes")
_GIB = 1024 ** 3


def _short_error(error: BaseException) -> str:
    text = str(error).replace("\r", " ").replace("\n", " ").strip()
    return f"{type(error).__name__}: {text[:400]}"


def resolve_base_model(reference: str, environ: dict[str, str] | None = None) -> Path:
    environ = os.environ if environ is None else environ
    candidate = Path(reference).expanduser()
    root_value = environ.get("TRAINING_BASE_MODEL_ROOT")
    if root_value and not candidate.is_absolute():
        root = Path(root_value).expanduser().resolve(strict=True)
        candidate = (root / candidate).resolve(strict=False)
        try:
            candidate.relative_to(root)
        except ValueError as error:
            raise ValueError("基模型路径逃逸 TRAINING_BASE_MODEL_ROOT") from error
        candidate = candidate.resolve(strict=True)
    else:
        if not candidate.is_absolute():
            raise ValueError("基模型不是本地绝对路径；Ollama 标签需通过 TRAINING_BASE_MODEL_ROOT 映射")
        candidate = candidate.resolve(strict=True)
    if not candidate.is_dir():
        raise ValueError("基模型路径不是目录")
    return candidate


def _local_weight_files(model_path: Path) -> list[Path]:
    for index_name in ("model.safetensors.index.json", "pytorch_model.bin.index.json"):
        index_path = model_path / index_name
        if not index_path.is_file():
            continue
        value = json.loads(index_path.read_text(encoding="utf-8"))
        weight_map = value.get("weight_map") if isinstance(value, dict) else None
        if not isinstance(weight_map, dict):
            raise ValueError(f"基模型权重索引无效：{index_name}")
        files: list[Path] = []
        for shard in set(weight_map.values()):
            if not isinstance(shard, str):
                raise ValueError("基模型权重索引含非法分片名")
            path = (model_path / shard).resolve(strict=True)
            try:
                path.relative_to(model_path)
            except ValueError as error:
                raise ValueError("基模型权重索引存在路径逃逸") from error
            if not path.is_file():
                raise ValueError("基模型权重分片不是普通文件")
            files.append(path)
        if not files:
            raise ValueError("基模型权重索引没有分片")
        return files
    files = sorted(
        path for pattern in ("*.safetensors", "pytorch_model*.bin")
        for path in model_path.glob(pattern) if path.is_file()
    )
    if not files:
        raise ValueError("基模型目录没有本地 safetensors 或 PyTorch 权重")
    return files


def run_preflight(
    task: TrainingTask,
    *,
    importer: Callable[[str], Any] = importlib.import_module,
    environ: dict[str, str] | None = None,
) -> dict[str, Any]:
    environ = os.environ if environ is None else environ
    errors: list[str] = []
    python_ok = (3, 10) <= (os.sys.version_info.major, os.sys.version_info.minor) < (3, 14)
    python_check = {
        "ok": python_ok,
        "version": platform.python_version(),
        "required": ">=3.10,<3.14",
    }
    if not python_ok:
        errors.append(f"Python 版本不受支持：{platform.python_version()}，要求 >=3.10,<3.14")

    dependencies: dict[str, Any] = {}
    modules: dict[str, Any] = {}
    for name in REQUIRED_MODULES:
        try:
            module = importer(name)
            modules[name] = module
            version = getattr(module, "__version__", None)
            if version is None:
                try:
                    version = importlib.metadata.version(name)
                except importlib.metadata.PackageNotFoundError:
                    version = "unknown"
            dependencies[name] = {"ok": True, "version": str(version)}
        except BaseException as error:
            if isinstance(error, (KeyboardInterrupt, SystemExit)):
                raise
            dependencies[name] = {"ok": False, "error": _short_error(error)}
            errors.append(f"依赖 {name} 不可用：{_short_error(error)}")

    gpu_check: dict[str, Any] = {
        "ok": False,
        "name": None,
        "freeVramGb": None,
        "totalVramGb": None,
        "requiredFreeVramGb": task.config["minFreeVramGb"],
    }
    torch = modules.get("torch")
    if torch is not None:
        try:
            if not torch.cuda.is_available() or torch.cuda.device_count() < 1:
                raise RuntimeError("没有可用的 CUDA GPU")
            free_bytes, total_bytes = torch.cuda.mem_get_info(0)
            free_vram = round(free_bytes / _GIB, 3)
            total_vram = round(total_bytes / _GIB, 3)
            gpu_check.update({
                "name": str(torch.cuda.get_device_name(0)),
                "freeVramGb": free_vram,
                "totalVramGb": total_vram,
            })
            if free_vram + 1e-9 < task.config["minFreeVramGb"]:
                raise RuntimeError(
                    f"GPU 可用显存不足：{free_vram:.3f} GiB < {task.config['minFreeVramGb']} GiB"
                )
            gpu_check["ok"] = True
        except BaseException as error:
            if isinstance(error, (KeyboardInterrupt, SystemExit)):
                raise
            gpu_check["error"] = _short_error(error)
            errors.append(str(error))

    try:
        free_disk = round(shutil.disk_usage(task.output_dir).free / _GIB, 3)
        disk_ok = free_disk + 1e-9 >= task.config["minFreeDiskGb"]
        disk_check: dict[str, Any] = {
            "ok": disk_ok,
            "freeDiskGb": free_disk,
            "requiredFreeDiskGb": task.config["minFreeDiskGb"],
        }
        if not disk_ok:
            errors.append(f"可用磁盘不足：{free_disk:.3f} GiB < {task.config['minFreeDiskGb']} GiB")
    except OSError as error:
        disk_check = {"ok": False, "error": _short_error(error)}
        errors.append(f"无法检查磁盘：{_short_error(error)}")

    model_path: Path | None = None
    try:
        model_path = resolve_base_model(task.base_model, environ)
        config_path = model_path / "config.json"
        if not config_path.is_file():
            raise ValueError("基模型目录缺少 config.json")
        _local_weight_files(model_path)
        model_check: dict[str, Any] = {
            "ok": True,
            "path": str(model_path),
            "configSha256": sha256_file(config_path),
            "localFilesOnly": True,
            "trustRemoteCode": False,
        }
        transformers = modules.get("transformers")
        if transformers is not None:
            transformers.AutoConfig.from_pretrained(
                str(model_path), local_files_only=True, trust_remote_code=False
            )
    except BaseException as error:
        if isinstance(error, (KeyboardInterrupt, SystemExit)):
            raise
        model_check = {"ok": False, "path": str(model_path) if model_path else None}
        model_check["error"] = _short_error(error)
        errors.append(f"本地基模型不可用：{_short_error(error)}")

    converter_value = environ.get("TRAINING_LLAMA_CPP_CONVERTER")
    try:
        if not converter_value:
            raise ValueError("未配置 TRAINING_LLAMA_CPP_CONVERTER，无法真实导出 GGUF")
        converter = Path(converter_value).expanduser().resolve(strict=True)
        if not converter.is_file() or converter.suffix != ".py":
            raise ValueError("GGUF 转换器必须是本地 Python 文件")
        converter_check: dict[str, Any] = {"ok": True, "path": str(converter)}
    except BaseException as error:
        if isinstance(error, (KeyboardInterrupt, SystemExit)):
            raise
        converter_check = {"ok": False, "error": _short_error(error)}
        errors.append(str(error))

    return {
        "ok": not errors,
        "offline": True,
        "python": python_check,
        "dependencies": dependencies,
        "gpu": gpu_check["name"],
        "freeVramGb": gpu_check["freeVramGb"],
        "gpuCheck": gpu_check,
        "disk": disk_check,
        "baseModel": model_check,
        "converter": converter_check,
        "errors": errors,
    }
