from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace

from support import make_task, read_result, write_document, write_pcm_wav
from speech_worker.contract import parse_task, read_task_document
from speech_worker.io_utils import sha256_file
from speech_worker.preflight import (
    ASR_MODEL_ENV,
    TTS_MODEL_ENV,
    preflight_report,
    run_preflight,
)
from speech_worker.worker import EXIT_BLOCKED, EXIT_FAILED, EXIT_SUCCEEDED, execute_task


class FakeAsrRunnerForOrchestration:
    """测试编排用：不声称执行真实 ASR，也不被生产入口使用。"""

    def __init__(self, transcript: str = "真实 runner 应返回的文本") -> None:
        self.transcript = transcript
        self.calls = []

    def __call__(self, task, device: str) -> str:
        self.calls.append((task, device))
        return self.transcript


class FakeTtsRunnerForOrchestration:
    """测试编排用：只写 PCM 测试夹具，不声称执行真实 TTS。"""

    def __init__(self, fail_after_write: bool = False) -> None:
        self.fail_after_write = fail_after_write
        self.calls = []

    def __call__(self, task, device: str, output_path: Path) -> None:
        self.calls.append((task, device, output_path))
        write_pcm_wav(output_path, seconds=0.25, sample_rate=22050)
        if self.fail_after_write:
            raise RuntimeError("测试专用 runner 失败")


def ready_preflight(kind: str, model: Path, **kwargs) -> dict:
    return {
        "status": "ready",
        "ready": True,
        "device": "cpu",
        "requestedDevice": kwargs["device"],
        "model": str(model),
        "errors": [],
    }


class WorkerOrchestrationTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temporary = tempfile.TemporaryDirectory()
        self.root = Path(self.temporary.name)
        self.document, self.task_path = make_task(self.root)
        self.task = parse_task(read_task_document(self.task_path), self.task_path)
        self.old_cuda_visibility = os.environ.get("CUDA_VISIBLE_DEVICES")

    def tearDown(self) -> None:
        if self.old_cuda_visibility is None:
            os.environ.pop("CUDA_VISIBLE_DEVICES", None)
        else:
            os.environ["CUDA_VISIBLE_DEVICES"] = self.old_cuda_visibility
        self.temporary.cleanup()

    def parse_tts(self, artifact_id: str = "artifact-tts"):
        document, task_path = make_task(self.root, "tts", artifact_id)
        return parse_task(read_task_document(task_path), task_path), task_path

    def test_asr_success_records_real_runner_orchestration_metadata(self) -> None:
        runner = FakeAsrRunnerForOrchestration("识别出的文字")
        code = execute_task(
            self.task,
            asr_runner=runner,
            preflight_runner=ready_preflight,
        )

        self.assertEqual(code, EXIT_SUCCEEDED)
        self.assertEqual(len(runner.calls), 1)
        result = read_result(self.task_path)
        self.assertEqual(result["status"], "succeeded")
        self.assertEqual(result["transcript"], "识别出的文字")
        self.assertEqual(result["model"], str(self.task.model))
        self.assertEqual(result["device"], "cpu")
        self.assertEqual(result["requestedDevice"], "cpu")
        self.assertEqual(result["audioHash"], self.task.input_audio.audio_hash)
        self.assertEqual(result["durationMs"], 1000)
        self.assertIs(type(result["latencyMs"]), int)
        self.assertGreaterEqual(result["latencyMs"], 0)
        self.assertIsNone(result["error"])
        self.assertFalse(list(self.task.output_dir.glob(".result.json.*.tmp")))

    def test_blocked_preflight_never_calls_asr_or_creates_transcript(self) -> None:
        runner = FakeAsrRunnerForOrchestration()
        blocked = {"status": "blocked", "device": "cpu", "errors": ["依赖 funasr 不可用"]}
        code = execute_task(
            self.task,
            asr_runner=runner,
            preflight_runner=lambda *args, **kwargs: blocked,
        )

        self.assertEqual(code, EXIT_BLOCKED)
        self.assertEqual(runner.calls, [])
        result = read_result(self.task_path)
        self.assertEqual(result["status"], "blocked")
        self.assertIn("funasr", result["error"])
        self.assertIsNone(result["transcript"])
        self.assertIsNone(result["audioHash"])

    def test_asr_runner_failure_cannot_claim_transcript_success(self) -> None:
        def failing_runner(task, device):
            raise RuntimeError("真实 ASR 未执行")

        code = execute_task(
            self.task,
            asr_runner=failing_runner,
            preflight_runner=ready_preflight,
        )

        self.assertEqual(code, EXIT_FAILED)
        result = read_result(self.task_path)
        self.assertEqual(result["status"], "failed")
        self.assertIn("真实 ASR 未执行", result["error"])
        self.assertIsNone(result["transcript"])
        self.assertIsNone(result["audioHash"])

    def test_tts_success_publishes_pcm_wav_atomically_and_hashes_output(self) -> None:
        task, task_path = self.parse_tts()
        runner = FakeTtsRunnerForOrchestration()
        code = execute_task(
            task,
            tts_runner=runner,
            preflight_runner=ready_preflight,
        )

        self.assertEqual(code, EXIT_SUCCEEDED)
        result = read_result(task_path)
        output = task.output_audio_path
        self.assertTrue(output.is_file())
        self.assertEqual(result["status"], "succeeded")
        self.assertEqual(result["outputAudioPath"], str(output))
        self.assertEqual(result["audioHash"], sha256_file(output))
        self.assertEqual(result["durationMs"], 250)
        self.assertEqual(result["device"], "cpu")
        self.assertFalse(list(task.output_dir.glob(".speech.*.wav")))

    def test_tts_failure_removes_partial_temporary_audio(self) -> None:
        task, task_path = self.parse_tts("artifact-tts-failure")
        runner = FakeTtsRunnerForOrchestration(fail_after_write=True)
        code = execute_task(
            task,
            tts_runner=runner,
            preflight_runner=ready_preflight,
        )

        self.assertEqual(code, EXIT_FAILED)
        result = read_result(task_path)
        self.assertEqual(result["status"], "failed")
        self.assertIsNone(result["outputAudioPath"])
        self.assertIsNone(result["audioHash"])
        self.assertFalse(task.output_audio_path.exists())
        self.assertFalse(list(task.output_dir.glob(".speech.*.wav")))

    def test_existing_success_is_reused_before_preflight_and_runner(self) -> None:
        first_runner = FakeAsrRunnerForOrchestration("只需识别一次")
        first_code = execute_task(
            self.task,
            asr_runner=first_runner,
            preflight_runner=ready_preflight,
        )
        original_result = self.task.result_path.read_bytes()

        def unexpected_call(*args, **kwargs):
            raise AssertionError("幂等命中不应再次 preflight 或推理")

        second_code = execute_task(
            self.task,
            asr_runner=unexpected_call,
            preflight_runner=unexpected_call,
        )

        self.assertEqual(first_code, EXIT_SUCCEEDED)
        self.assertEqual(second_code, EXIT_SUCCEEDED)
        self.assertEqual(len(first_runner.calls), 1)
        self.assertEqual(self.task.result_path.read_bytes(), original_result)

    def test_changed_asr_input_invalidates_fingerprint_and_reruns(self) -> None:
        first_runner = FakeAsrRunnerForOrchestration("第一次")
        execute_task(self.task, asr_runner=first_runner, preflight_runner=ready_preflight)
        write_pcm_wav(self.task.input_audio.path, seconds=2)
        changed_task = parse_task(read_task_document(self.task_path), self.task_path)
        second_runner = FakeAsrRunnerForOrchestration("第二次")

        code = execute_task(
            changed_task,
            asr_runner=second_runner,
            preflight_runner=ready_preflight,
        )

        self.assertEqual(code, EXIT_SUCCEEDED)
        self.assertEqual(len(second_runner.calls), 1)
        result = read_result(self.task_path)
        self.assertEqual(result["transcript"], "第二次")
        self.assertEqual(result["durationMs"], 2000)
        self.assertNotEqual(result["taskFingerprint"], self.task.fingerprint)

    def test_tampered_tts_output_is_not_reused(self) -> None:
        task, task_path = self.parse_tts("artifact-tts-tampered")
        first_runner = FakeTtsRunnerForOrchestration()
        execute_task(task, tts_runner=first_runner, preflight_runner=ready_preflight)
        write_pcm_wav(task.output_audio_path, seconds=0.5, sample_rate=24000)
        second_runner = FakeTtsRunnerForOrchestration()

        code = execute_task(
            task,
            tts_runner=second_runner,
            preflight_runner=ready_preflight,
        )

        self.assertEqual(code, EXIT_SUCCEEDED)
        self.assertEqual(len(second_runner.calls), 1)
        self.assertEqual(read_result(task_path)["audioHash"], sha256_file(task.output_audio_path))


class PreflightTests(unittest.TestCase):
    def test_unconfigured_capabilities_skip_dependency_imports(self) -> None:
        def unexpected_import(name):
            raise AssertionError(f"未配置能力不应导入 {name}")

        report = preflight_report(
            environ={},
            importer=unexpected_import,
            version_info=(3, 10, 12),
        )

        for kind, variable in (("asr", ASR_MODEL_ENV), ("tts", TTS_MODEL_ENV)):
            self.assertEqual(report[kind]["status"], "blocked")
            self.assertFalse(report[kind]["ready"])
            self.assertEqual(report[kind]["dependencies"], {})
            self.assertIn(variable, report[kind]["errors"][0])

    def test_configured_capabilities_use_injected_dependency_checks_only(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            model = Path(temporary)
            fake_torch = SimpleNamespace(
                __version__="test-torch",
                cuda=SimpleNamespace(is_available=lambda: False),
            )

            def fake_importer(name):
                if name == "torch":
                    return fake_torch
                return SimpleNamespace(__version__="test-only")

            report = preflight_report(
                environ={ASR_MODEL_ENV: str(model), TTS_MODEL_ENV: str(model)},
                importer=fake_importer,
                version_info=(3, 11, 9),
            )

        self.assertEqual(report["asr"]["status"], "ready")
        self.assertEqual(report["asr"]["device"], "cpu")
        self.assertEqual(report["tts"]["status"], "blocked")
        self.assertTrue(any("3.10.x" in error for error in report["tts"]["errors"]))
        self.assertEqual(set(report["asr"]["dependencies"]), {"funasr", "torch"})
        self.assertEqual(set(report["tts"]["dependencies"]), {"torch", "torchaudio", "cosyvoice"})

    def test_explicit_cuda_is_blocked_when_unavailable(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            model = Path(temporary)
            fake_torch = SimpleNamespace(cuda=SimpleNamespace(is_available=lambda: False))
            report = run_preflight(
                "asr",
                model,
                device="cuda",
                importer=lambda name: fake_torch if name == "torch" else SimpleNamespace(),
                version_info=(3, 10, 12),
            )

        self.assertEqual(report["status"], "blocked")
        self.assertIsNone(report["device"])
        self.assertTrue(any("cuda" in error for error in report["errors"]))

    def test_preflight_cli_stdout_is_single_json_document(self) -> None:
        worker_root = Path(__file__).resolve().parents[1]
        environment = dict(os.environ, PYTHONDONTWRITEBYTECODE="1")
        environment.pop(ASR_MODEL_ENV, None)
        environment.pop(TTS_MODEL_ENV, None)
        completed = subprocess.run(
            [sys.executable, "-m", "speech_worker", "--preflight"],
            cwd=worker_root,
            env=environment,
            capture_output=True,
            text=True,
            timeout=20,
            check=False,
        )

        self.assertEqual(completed.returncode, 0, completed.stderr)
        report = json.loads(completed.stdout)
        self.assertEqual(report["asr"]["status"], "blocked")
        self.assertEqual(report["tts"]["status"], "blocked")
        self.assertEqual(len(completed.stdout.strip().splitlines()), 1)


class FixedCommandTests(unittest.TestCase):
    def test_fixed_positional_command_writes_failed_result_for_illegal_field(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            document, task_path = make_task(Path(temporary))
            document["command"] = "arbitrary"
            write_document(task_path, document)
            worker_root = Path(__file__).resolve().parents[1]
            completed = subprocess.run(
                [sys.executable, "-m", "speech_worker", str(task_path)],
                cwd=worker_root,
                env=dict(os.environ, PYTHONDONTWRITEBYTECODE="1"),
                capture_output=True,
                text=True,
                timeout=20,
                check=False,
            )

            self.assertEqual(completed.returncode, EXIT_FAILED, completed.stderr)
            payload = json.loads(completed.stdout)
            self.assertEqual(payload["status"], "failed")
            self.assertIn("非法字段", payload["error"])
            self.assertEqual(read_result(task_path)["status"], "failed")
            self.assertFalse((task_path.parent / "speech.wav").exists())


if __name__ == "__main__":
    unittest.main()
