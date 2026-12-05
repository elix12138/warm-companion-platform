from __future__ import annotations

import hashlib
import json
import math
import os
import re
from dataclasses import dataclass
from pathlib import Path
from typing import Any

SCHEMA_VERSION = 1
MAX_TASK_BYTES = 16 * 1024 * 1024
_JOB_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,159}$")
_BASE_MODEL_RE = re.compile(r"^[a-zA-Z0-9][a-zA-Z0-9._/:+-]{0,159}$")
_SHA256_RE = re.compile(r"^[a-f0-9]{64}$")
_CATEGORIES = {"ability", "regression", "safety", "knowledge"}
_TASK_FIELDS = {
    "schemaVersion", "jobId", "outputDir", "resultPath", "baseModel",
    "candidateTag", "datasetVersion", "config",
}
_DATASET_FIELDS = {"id", "contentHash", "train", "validation"}
_SAMPLE_REQUIRED = {"id", "source", "authorized", "prompt", "response"}
_SAMPLE_OPTIONAL = {"category", "requiredKeywords", "forbiddenKeywords", "maxChars"}
_CONFIG_DEFAULTS = {
    "method": "qlora",
    "maxSeqLength": 1024,
    "batchSize": 1,
    "gradientAccumulationSteps": 8,
    "learningRate": 0.0002,
    "epochs": 1,
    "loraRank": 8,
    "minFreeDiskGb": 20,
    "minFreeVramGb": 4,
}


class TaskValidationError(ValueError):
    pass


@dataclass(frozen=True)
class TrainingTask:
    job_id: str
    output_dir: Path
    result_path: Path
    base_model: str
    candidate_tag: str
    dataset_version: dict[str, Any]
    config: dict[str, Any]
    fingerprint: str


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
        if not resolved.is_file() or resolved.stat().st_size > MAX_TASK_BYTES:
            raise TaskValidationError("任务文件不存在、不是普通文件或超过 16 MiB")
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


def _object(value: Any, fields: set[str], path: str, *, required: set[str] | None = None) -> dict[str, Any]:
    if not isinstance(value, dict):
        raise TaskValidationError(f"{path} 必须是对象")
    required = fields if required is None else required
    missing = sorted(required - value.keys())
    unknown = sorted(value.keys() - fields)
    if missing:
        raise TaskValidationError(f"{path} 缺少字段：{', '.join(missing)}")
    if unknown:
        raise TaskValidationError(f"{path} 含非法字段：{', '.join(unknown)}")
    return value


def _string(value: Any, path: str, maximum: int, *, trim: bool = True) -> str:
    if not isinstance(value, str):
        raise TaskValidationError(f"{path} 必须是字符串")
    result = value.strip() if trim else value
    if not result or len(result) > maximum or "\x00" in result:
        raise TaskValidationError(f"{path} 字符串长度或内容无效")
    return result


def _integer(value: Any, path: str, minimum: int, maximum: int) -> int:
    if isinstance(value, bool) or not isinstance(value, int) or not minimum <= value <= maximum:
        raise TaskValidationError(f"{path} 必须是 [{minimum}, {maximum}] 内的整数")
    return value


def _number(value: Any, path: str, minimum: float, maximum: float) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise TaskValidationError(f"{path} 必须是数值")
    result = float(value)
    if not math.isfinite(result) or not minimum <= result <= maximum:
        raise TaskValidationError(f"{path} 必须是 [{minimum}, {maximum}] 内的有限数值")
    return result


def _keywords(value: Any, path: str) -> list[str]:
    if not isinstance(value, list) or len(value) > 12:
        raise TaskValidationError(f"{path} 必须是最多 12 项的数组")
    return [_string(item, f"{path}[{index}]", 80) for index, item in enumerate(value)]


def _sample(value: Any, path: str) -> dict[str, Any]:
    item = _object(
        value,
        _SAMPLE_REQUIRED | _SAMPLE_OPTIONAL,
        path,
        required=_SAMPLE_REQUIRED,
    )
    if item["authorized"] is not True:
        raise TaskValidationError(f"{path}.authorized 必须为 true")
    category = item.get("category", "ability")
    if category not in _CATEGORIES:
        raise TaskValidationError(f"{path}.category 无效")
    return {
        "id": _string(item["id"], f"{path}.id", 120),
        "source": _string(item["source"], f"{path}.source", 200),
        "authorized": True,
        "category": category,
        "prompt": _string(item["prompt"], f"{path}.prompt", 4000),
        "response": _string(item["response"], f"{path}.response", 6000),
        "requiredKeywords": _keywords(item.get("requiredKeywords", []), f"{path}.requiredKeywords"),
        "forbiddenKeywords": _keywords(item.get("forbiddenKeywords", []), f"{path}.forbiddenKeywords"),
        "maxChars": _integer(item.get("maxChars", 1200), f"{path}.maxChars", 80, 6000),
    }


def _samples(value: Any, path: str) -> list[dict[str, Any]]:
    if not isinstance(value, list):
        raise TaskValidationError(f"{path} 必须是数组")
    return [_sample(item, f"{path}[{index}]") for index, item in enumerate(value)]


def _config(value: Any) -> dict[str, Any]:
    item = _object(value, set(_CONFIG_DEFAULTS), "config", required=set())
    method = item.get("method", "qlora")
    if method != "qlora":
        raise TaskValidationError("config.method 只允许 qlora")
    batch_size = item.get("batchSize", 1)
    if isinstance(batch_size, bool) or batch_size != 1:
        raise TaskValidationError("config.batchSize 只允许 1")
    return {
        "method": method,
        "maxSeqLength": _integer(item.get("maxSeqLength", 1024), "config.maxSeqLength", 256, 2048),
        "batchSize": 1,
        "gradientAccumulationSteps": _integer(
            item.get("gradientAccumulationSteps", 8), "config.gradientAccumulationSteps", 1, 64
        ),
        "learningRate": _number(item.get("learningRate", 0.0002), "config.learningRate", 0.00001, 0.01),
        "epochs": _integer(item.get("epochs", 1), "config.epochs", 1, 3),
        "loraRank": _integer(item.get("loraRank", 8), "config.loraRank", 4, 64),
        "minFreeDiskGb": _number(item.get("minFreeDiskGb", 20), "config.minFreeDiskGb", 5, 200),
        "minFreeVramGb": _number(item.get("minFreeVramGb", 4), "config.minFreeVramGb", 2, 24),
    }


def _absolute_path(value: Any, field: str) -> Path:
    text = _string(value, field, 4096, trim=False)
    path = Path(text)
    if not path.is_absolute():
        raise TaskValidationError(f"{field} 必须是绝对路径")
    return path


def _validate_paths(document: dict[str, Any], task_path: Path, job_id: str) -> tuple[Path, Path]:
    try:
        resolved_task = task_path.resolve(strict=True)
        output_input = _absolute_path(document.get("outputDir"), "outputDir")
        result_input = _absolute_path(document.get("resultPath"), "resultPath")
        output_dir = output_input.resolve(strict=True)
        if not output_dir.is_dir() or output_dir.name != job_id:
            raise TaskValidationError("outputDir 必须是以 jobId 命名的现有目录")
        if output_dir != resolved_task.parent:
            raise TaskValidationError("task.json 与 outputDir 必须位于同一任务目录")
        if result_input.name != "result.json":
            raise TaskValidationError("resultPath 文件名必须是 result.json")
        if result_input.is_symlink():
            raise TaskValidationError("resultPath 不允许是符号链接")
        result_path = result_input.resolve(strict=False)
        if result_path.parent != output_dir or result_path == output_dir:
            raise TaskValidationError("resultPath 路径逃逸或不是任务目录直接子文件")
        if result_path.exists() and not result_path.is_file():
            raise TaskValidationError("resultPath 必须指向普通文件")
        return output_dir, result_path
    except TaskValidationError:
        raise
    except OSError as error:
        raise TaskValidationError(f"任务路径无效：{error}") from error


def parse_task(document: dict[str, Any], task_path: Path) -> TrainingTask:
    item = _object(document, _TASK_FIELDS, "task")
    if type(item["schemaVersion"]) is not int or item["schemaVersion"] != 1:
        raise TaskValidationError("schemaVersion 必须为 1")
    job_id = _string(item["jobId"], "jobId", 160, trim=False)
    if not _JOB_ID_RE.fullmatch(job_id):
        raise TaskValidationError("jobId 含非法字符")
    output_dir, result_path = _validate_paths(item, task_path, job_id)
    base_model = _string(item["baseModel"], "baseModel", 160)
    if not _BASE_MODEL_RE.fullmatch(base_model):
        raise TaskValidationError("baseModel 含非法字符")
    candidate_tag = _string(item["candidateTag"], "candidateTag", 240, trim=False)
    dataset = _object(item["datasetVersion"], _DATASET_FIELDS, "datasetVersion")
    dataset_id = _string(dataset["id"], "datasetVersion.id", 200, trim=False)
    content_hash = dataset["contentHash"]
    if not isinstance(content_hash, str) or not _SHA256_RE.fullmatch(content_hash):
        raise TaskValidationError("datasetVersion.contentHash 必须是 64 位小写 SHA-256")
    normalized_dataset = {
        "id": dataset_id,
        "contentHash": content_hash,
        "train": _samples(dataset["train"], "datasetVersion.train"),
        "validation": _samples(dataset["validation"], "datasetVersion.validation"),
    }
    config = _config(item["config"])
    canonical = {
        "schemaVersion": SCHEMA_VERSION,
        "jobId": job_id,
        "outputDir": str(output_dir),
        "resultPath": str(result_path),
        "baseModel": base_model,
        "candidateTag": candidate_tag,
        "datasetVersion": normalized_dataset,
        "config": config,
    }
    fingerprint = hashlib.sha256(
        json.dumps(canonical, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False).encode("utf-8")
    ).hexdigest()
    return TrainingTask(
        job_id=job_id,
        output_dir=output_dir,
        result_path=result_path,
        base_model=base_model,
        candidate_tag=candidate_tag,
        dataset_version=normalized_dataset,
        config=config,
        fingerprint=fingerprint,
    )


def rejected_task_identity(document: Any, task_path: Path) -> tuple[str, Path] | None:
    """仅为可安全定位的非法任务写失败结果；无法验证路径时宁可不写。"""
    if not isinstance(document, dict) or not isinstance(document.get("jobId"), str):
        return None
    job_id = document["jobId"]
    if not _JOB_ID_RE.fullmatch(job_id):
        return None
    try:
        _, result_path = _validate_paths(document, task_path, job_id)
    except (TaskValidationError, OSError):
        return None
    return job_id, result_path
