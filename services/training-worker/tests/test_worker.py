from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from support import read_result, task_document, write_document
from training_worker.cancellation import CancellationToken, TrainingInterrupted
from training_worker.contract import parse_task, read_task_document
from training_worker.worker import EXIT_BLOCKED, EXIT_FAILED, EXIT_INTERRUPTED, execute_task


class WorkerExecutionTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temporary = tempfile.TemporaryDirectory()
        self.root = Path(self.temporary.name)
        self.document, self.task_path = task_document(self.root)
        self.task = parse_task(read_task_document(self.task_path), self.task_path)
        self.good_preflight = {"ok": True, "errors": [], "baseModel": {"path": "unused"}, "converter": {"path": "unused"}}

    def tearDown(self) -> None:
        self.temporary.cleanup()

    def assert_no_candidate_fields(self, result: dict) -> None:
        for key in ("candidateTag", "artifactPath", "artifactSha256", "modelfilePath", "modelfileSha256"):
            self.assertIsNone(result[key])
        self.assertFalse((self.task.output_dir / "candidate.gguf").exists())

    def test_blocked_preflight_never_calls_training_or_creates_candidate(self) -> None:
        blocked = {"ok": False, "errors": ["RTX 3060 可用显存不足"], "gpu": "RTX 3060", "freeVramGb": 1.2}
        with mock.patch("training_worker.worker.run_preflight", return_value=blocked), \
                mock.patch("training_worker.worker.run_qlora") as training:
            code = execute_task(self.task)

        self.assertEqual(code, EXIT_BLOCKED)
        training.assert_not_called()
        result = read_result(self.task_path)
        self.assertEqual(result["status"], "blocked")
        self.assertTrue(result["recoverable"])
        self.assertIn("显存不足", result["error"])
        self.assertEqual(result["preflight"], blocked)
        self.assert_no_candidate_fields(result)
        state = json.loads((self.task.output_dir / "worker-state.json").read_text(encoding="utf-8"))
        self.assertEqual(state["stage"], "blocked")
        self.assertFalse(list(self.task.output_dir.glob(".result.json.*.tmp")))

    def test_interruption_is_failed_recoverable_and_checkpoint_survives_relaunch(self) -> None:
        observed_checkpoints = []

        def interrupt(_task, state, _token, _preflight):
            state.resume["checkpoint"] = "checkpoint-1"
            raise TrainingInterrupted("测试中断")

        def fail_after_recovery(_task, state, _token, _preflight):
            observed_checkpoints.append(state.resume["checkpoint"])
            raise RuntimeError("恢复后的测试失败")

        with mock.patch("training_worker.worker.run_preflight", return_value=self.good_preflight), \
                mock.patch("training_worker.worker.run_qlora", side_effect=interrupt):
            first_code = execute_task(self.task)
        first_result = read_result(self.task_path)

        relaunched = parse_task(read_task_document(self.task_path), self.task_path)
        with mock.patch("training_worker.worker.run_preflight", return_value=self.good_preflight), \
                mock.patch("training_worker.worker.run_qlora", side_effect=fail_after_recovery):
            second_code = execute_task(relaunched)

        self.assertEqual(first_code, EXIT_INTERRUPTED)
        self.assertEqual(second_code, EXIT_FAILED)
        self.assertEqual(first_result["status"], "failed")
        self.assertTrue(first_result["recoverable"])
        self.assert_no_candidate_fields(first_result)
        self.assertEqual(observed_checkpoints, ["checkpoint-1"])
        state = json.loads((self.task.output_dir / "worker-state.json").read_text(encoding="utf-8"))
        self.assertEqual(state["checkpoint"], "checkpoint-1")

    def test_cancel_token_maps_to_api_recoverable_failed_status(self) -> None:
        token = CancellationToken()
        token.request("用户取消测试")
        with mock.patch("training_worker.worker.run_preflight") as preflight:
            code = execute_task(self.task, token)

        self.assertEqual(code, EXIT_INTERRUPTED)
        preflight.assert_not_called()
        result = read_result(self.task_path)
        self.assertEqual(result["status"], "failed")
        self.assertTrue(result["recoverable"])
        self.assertEqual(result["error"], "用户取消测试")
        self.assert_no_candidate_fields(result)

    def test_training_exception_and_incomplete_outcome_cannot_claim_success(self) -> None:
        for side_effect, expected in ((RuntimeError("未执行训练"), "未执行训练"), ({}, "未返回完整制品")):
            with self.subTest(expected=expected):
                self.document, self.task_path = task_document(self.root, f"job-{len(expected)}")
                self.task = parse_task(read_task_document(self.task_path), self.task_path)
                effect = {"side_effect": side_effect} if isinstance(side_effect, Exception) else {"return_value": side_effect}
                with mock.patch("training_worker.worker.run_preflight", return_value=self.good_preflight), \
                        mock.patch("training_worker.worker.run_qlora", **effect):
                    code = execute_task(self.task)
                self.assertEqual(code, EXIT_FAILED)
                result = read_result(self.task_path)
                self.assertEqual(result["status"], "failed")
                self.assertIn(expected, result["error"])
                self.assert_no_candidate_fields(result)

    def test_bad_artifact_hash_cannot_claim_success(self) -> None:
        artifact = self.task.output_dir / "candidate.gguf"
        artifact.write_bytes(b"GGUF-test-only-not-a-candidate")
        (self.task.output_dir / "Modelfile").write_text(f"FROM {artifact}\n", encoding="utf-8")
        forged = {
            "candidateTag": self.task.candidate_tag,
            "artifactPath": str(artifact),
            "artifactSha256": "0" * 64,
            "modelfilePath": str(self.task.output_dir / "Modelfile"),
            "modelfileSha256": "0" * 64,
            "metrics": {},
        }
        with mock.patch("training_worker.worker.run_preflight", return_value=self.good_preflight), \
                mock.patch("training_worker.worker.run_qlora", return_value=forged):
            code = execute_task(self.task)

        self.assertEqual(code, EXIT_FAILED)
        result = read_result(self.task_path)
        self.assertEqual(result["status"], "failed")
        self.assertIn("SHA-256", result["error"])
        for key in ("candidateTag", "artifactPath", "artifactSha256", "modelfilePath", "modelfileSha256"):
            self.assertIsNone(result[key])

    def test_empty_training_split_fails_before_preflight(self) -> None:
        self.document["datasetVersion"]["train"] = []
        write_document(self.task_path, self.document)
        self.task = parse_task(read_task_document(self.task_path), self.task_path)
        with mock.patch("training_worker.worker.run_preflight") as preflight:
            code = execute_task(self.task)

        self.assertEqual(code, EXIT_FAILED)
        preflight.assert_not_called()
        result = read_result(self.task_path)
        self.assertFalse(result["recoverable"])
        self.assertIn("训练集为空", result["error"])
        self.assert_no_candidate_fields(result)

    def test_fixed_module_entry_rejects_forged_command(self) -> None:
        self.document["command"] = "arbitrary"
        write_document(self.task_path, self.document)
        worker_root = Path(__file__).resolve().parents[1]
        environment = dict(os.environ, PYTHONDONTWRITEBYTECODE="1")
        completed = subprocess.run(
            [sys.executable, "-m", "training_worker", "--task", str(self.task_path)],
            cwd=worker_root,
            env=environment,
            capture_output=True,
            text=True,
            timeout=20,
            check=False,
        )

        self.assertEqual(completed.returncode, EXIT_FAILED, completed.stderr)
        self.assertEqual(read_result(self.task_path)["status"], "failed")
        self.assertFalse((self.task.output_dir / "candidate.gguf").exists())


if __name__ == "__main__":
    unittest.main()
