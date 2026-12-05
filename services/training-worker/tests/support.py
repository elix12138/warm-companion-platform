from __future__ import annotations

import json
from pathlib import Path
from typing import Any


def sample(sample_id: str = "sample-a") -> dict[str, Any]:
    return {
        "id": sample_id,
        "source": "manual:authorized-test",
        "authorized": True,
        "category": "ability",
        "prompt": "今天有点累",
        "response": "我会陪你慢慢整理。",
        "requiredKeywords": [],
        "forbiddenKeywords": [],
        "maxChars": 1200,
    }


def task_document(root: Path, job_id: str = "job-test") -> tuple[dict[str, Any], Path]:
    output_dir = root / job_id
    output_dir.mkdir(parents=True, exist_ok=True)
    document = {
        "schemaVersion": 1,
        "jobId": job_id,
        "outputDir": str(output_dir),
        "resultPath": str(output_dir / "result.json"),
        "baseModel": "qwen2.5:7b",
        "candidateTag": "warm-test:candidate",
        "datasetVersion": {
            "id": "dataset-version-test",
            "contentHash": "a" * 64,
            "train": [sample("sample-a"), sample("sample-b")],
            "validation": [sample("sample-c")],
        },
        "config": {
            "method": "qlora",
            "maxSeqLength": 1024,
            "batchSize": 1,
            "gradientAccumulationSteps": 8,
            "learningRate": 0.0002,
            "epochs": 1,
            "loraRank": 8,
            "minFreeDiskGb": 20,
            "minFreeVramGb": 4,
        },
    }
    task_path = output_dir / "task.json"
    task_path.write_text(json.dumps(document, ensure_ascii=False), encoding="utf-8")
    return document, task_path


def write_document(task_path: Path, document: dict[str, Any]) -> None:
    task_path.write_text(json.dumps(document, ensure_ascii=False, allow_nan=True), encoding="utf-8")


def read_result(task_path: Path) -> dict[str, Any]:
    return json.loads((task_path.parent / "result.json").read_text(encoding="utf-8"))
