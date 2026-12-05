from __future__ import annotations

import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

from support import task_document, write_document
from training_worker.contract import parse_task, read_task_document
from training_worker.preflight import REQUIRED_MODULES, resolve_base_model, run_preflight


class FakeCuda:
    def __init__(self, free_gib: float = 1.0, total_gib: float = 8.0):
        self.free = int(free_gib * 1024 ** 3)
        self.total = int(total_gib * 1024 ** 3)

    def is_available(self):
        return True

    def device_count(self):
        return 1

    def mem_get_info(self, _device):
        return self.free, self.total

    def get_device_name(self, _device):
        return "RTX Test GPU"


class PreflightTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temporary = tempfile.TemporaryDirectory()
        self.root = Path(self.temporary.name)
        self.document, self.task_path = task_document(self.root)
        self.model = self.root / "base-model"
        self.model.mkdir()
        (self.model / "config.json").write_text('{"model_type":"test"}', encoding="utf-8")
        (self.model / "model.safetensors").write_bytes(b"local-test-weight-placeholder")
        self.converter = self.root / "convert_hf_to_gguf.py"
        self.converter.write_text("# test placeholder; never executed\n", encoding="utf-8")
        self.document["baseModel"] = self.model.as_posix()
        write_document(self.task_path, self.document)
        self.task = parse_task(read_task_document(self.task_path), self.task_path)
        self.auto_config_calls = []
        auto_config = SimpleNamespace(from_pretrained=self._from_pretrained)
        self.modules = {
            "torch": SimpleNamespace(__version__="test", cuda=FakeCuda()),
            "transformers": SimpleNamespace(__version__="test", AutoConfig=auto_config),
        }
        for name in REQUIRED_MODULES:
            self.modules.setdefault(name, SimpleNamespace(__version__="test"))

    def tearDown(self) -> None:
        self.temporary.cleanup()

    def _from_pretrained(self, path, **kwargs):
        self.auto_config_calls.append((path, kwargs))
        return object()

    def importer(self, name):
        return self.modules[name]

    def environment(self):
        return {"TRAINING_LLAMA_CPP_CONVERTER": str(self.converter)}

    def test_real_checks_report_insufficient_vram_and_disk(self) -> None:
        disk = SimpleNamespace(free=1024 ** 3)
        with mock.patch("training_worker.preflight.shutil.disk_usage", return_value=disk):
            result = run_preflight(self.task, importer=self.importer, environ=self.environment())

        self.assertFalse(result["ok"])
        self.assertTrue(result["offline"])
        self.assertTrue(all(result["dependencies"][name]["ok"] for name in REQUIRED_MODULES))
        self.assertEqual(result["gpu"], "RTX Test GPU")
        self.assertEqual(result["freeVramGb"], 1.0)
        self.assertFalse(result["gpuCheck"]["ok"])
        self.assertFalse(result["disk"]["ok"])
        self.assertTrue(result["baseModel"]["ok"])
        self.assertTrue(result["converter"]["ok"])
        self.assertIn("显存不足", "；".join(result["errors"]))
        self.assertIn("磁盘不足", "；".join(result["errors"]))
        self.assertEqual(self.auto_config_calls[0][1], {"local_files_only": True, "trust_remote_code": False})

    def test_missing_dependencies_and_cuda_are_explicitly_not_ok(self) -> None:
        def missing(name):
            raise ModuleNotFoundError(f"No module named {name}")

        result = run_preflight(self.task, importer=missing, environ={})

        self.assertFalse(result["ok"])
        for name in REQUIRED_MODULES:
            self.assertFalse(result["dependencies"][name]["ok"])
            self.assertIn(name, "；".join(result["errors"]))
        self.assertIsNone(result["gpu"])
        self.assertFalse(result["gpuCheck"]["ok"])
        self.assertFalse(result["converter"]["ok"])

    def test_base_model_root_cannot_escape(self) -> None:
        root = self.root / "models"
        root.mkdir()
        with self.assertRaisesRegex(ValueError, "路径逃逸"):
            resolve_base_model("../outside", {"TRAINING_BASE_MODEL_ROOT": str(root)})

    def test_ollama_tag_requires_local_mapping(self) -> None:
        with self.assertRaisesRegex(ValueError, "TRAINING_BASE_MODEL_ROOT"):
            resolve_base_model("qwen2.5:7b", {})

    def test_missing_local_weights_are_blocked(self) -> None:
        (self.model / "model.safetensors").unlink()
        result = run_preflight(self.task, importer=self.importer, environ=self.environment())
        self.assertFalse(result["baseModel"]["ok"])
        self.assertIn("没有本地", result["baseModel"]["error"])


if __name__ == "__main__":
    unittest.main()
