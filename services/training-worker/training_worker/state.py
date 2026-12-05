from __future__ import annotations

import json
import re
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from .contract import TrainingTask
from .io_utils import atomic_write_json

_CHECKPOINT_RE = re.compile(r"^checkpoint-[1-9][0-9]*$")
_SHA256_RE = re.compile(r"^[a-f0-9]{64}$")


class WorkerState:
    def __init__(self, task: TrainingTask):
        self.task = task
        self.path = task.output_dir / "worker-state.json"
        self.resume = self._load()

    def _load(self) -> dict[str, Any]:
        empty: dict[str, Any] = {"checkpoint": None, "adapterReady": False, "artifactSha256": None}
        try:
            if self.path.stat().st_size > 64 * 1024:
                return empty
            value = json.loads(self.path.read_text(encoding="utf-8"))
        except (OSError, UnicodeError, json.JSONDecodeError):
            return empty
        if not isinstance(value, dict):
            return empty
        if (
            value.get("schemaVersion") != 1
            or value.get("jobId") != self.task.job_id
            or value.get("taskSha256") != self.task.fingerprint
        ):
            return empty
        checkpoint = value.get("checkpoint")
        if checkpoint is not None and (not isinstance(checkpoint, str) or not _CHECKPOINT_RE.fullmatch(checkpoint)):
            checkpoint = None
        artifact_hash = value.get("artifactSha256")
        if artifact_hash is not None and (not isinstance(artifact_hash, str) or not _SHA256_RE.fullmatch(artifact_hash)):
            artifact_hash = None
        return {
            "checkpoint": checkpoint,
            "adapterReady": value.get("adapterReady") is True,
            "artifactSha256": artifact_hash,
        }

    def save(self, stage: str, recoverable: bool, error: str | None = None) -> None:
        value = {
            "schemaVersion": 1,
            "jobId": self.task.job_id,
            "taskSha256": self.task.fingerprint,
            "stage": stage,
            "recoverable": recoverable,
            "updatedAt": datetime.now(timezone.utc).isoformat(),
            **self.resume,
        }
        if error is not None:
            value["error"] = error[:2000]
        atomic_write_json(self.path, value)
