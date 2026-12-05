from __future__ import annotations

import copy
import json
import tempfile
import unittest
from pathlib import Path

from support import read_result, sample, task_document, write_document
from training_worker.contract import TaskValidationError, parse_task, read_task_document
from training_worker.worker import EXIT_FAILED, main


class TaskContractTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temporary = tempfile.TemporaryDirectory()
        self.root = Path(self.temporary.name)
        self.document, self.task_path = task_document(self.root)

    def tearDown(self) -> None:
        self.temporary.cleanup()

    def parse(self):
        return parse_task(read_task_document(self.task_path), self.task_path)

    def test_valid_task_matches_defaults_and_contains_no_test_split(self) -> None:
        minimal_sample = sample()
        for key in ("category", "requiredKeywords", "forbiddenKeywords", "maxChars"):
            del minimal_sample[key]
        self.document["datasetVersion"]["train"] = [minimal_sample]
        self.document["config"] = {}
        write_document(self.task_path, self.document)

        task = self.parse()

        self.assertEqual(task.config["method"], "qlora")
        self.assertEqual(task.config["maxSeqLength"], 1024)
        self.assertEqual(task.dataset_version["train"][0]["category"], "ability")
        self.assertEqual(task.dataset_version["train"][0]["maxChars"], 1200)
        self.assertNotIn("test", task.dataset_version)
        self.assertEqual(len(task.fingerprint), 64)

    def test_command_and_other_unknown_fields_are_rejected(self) -> None:
        mutations = [
            lambda value: value.update({"command": "arbitrary"}),
            lambda value: value["config"].update({"command": "arbitrary"}),
            lambda value: value["datasetVersion"].update({"test": [sample("holdout")]}),
            lambda value: value["datasetVersion"]["train"][0].update({"command": "arbitrary"}),
        ]
        for mutate in mutations:
            with self.subTest(mutate=mutate):
                document = copy.deepcopy(self.document)
                mutate(document)
                write_document(self.task_path, document)
                with self.assertRaises(TaskValidationError):
                    self.parse()

    def test_output_and_result_path_escape_are_rejected(self) -> None:
        mutations = [
            ("outputDir", str(self.root)),
            ("outputDir", "relative/job-test"),
            ("resultPath", str(self.root / "result.json")),
            ("resultPath", str(self.task_path.parent / "other.json")),
            ("resultPath", str(self.task_path.parent / ".." / "result.json")),
        ]
        for field, value in mutations:
            with self.subTest(field=field, value=value):
                document = copy.deepcopy(self.document)
                document[field] = value
                write_document(self.task_path, document)
                with self.assertRaises(TaskValidationError):
                    self.parse()

    def test_output_directory_must_match_job_id(self) -> None:
        other = self.root / "other-job"
        other.mkdir()
        self.document["outputDir"] = str(other)
        self.document["resultPath"] = str(other / "result.json")
        write_document(self.task_path, self.document)
        with self.assertRaisesRegex(TaskValidationError, "outputDir|同一任务目录"):
            self.parse()

    def test_unauthorized_samples_and_invalid_numbers_are_rejected(self) -> None:
        self.document["datasetVersion"]["train"][0]["authorized"] = False
        write_document(self.task_path, self.document)
        with self.assertRaisesRegex(TaskValidationError, "authorized"):
            self.parse()

        self.document, self.task_path = task_document(self.root, "job-numbers")
        self.document["config"]["batchSize"] = True
        write_document(self.task_path, self.document)
        with self.assertRaises(TaskValidationError):
            self.parse()

    def test_duplicate_json_keys_and_nan_are_rejected(self) -> None:
        raw = self.task_path.read_text(encoding="utf-8")
        self.task_path.write_text(raw.replace('"jobId": "job-test"', '"jobId": "job-test", "jobId": "job-forged"', 1), encoding="utf-8")
        with self.assertRaisesRegex(TaskValidationError, "重复字段"):
            self.parse()

        self.document, self.task_path = task_document(self.root, "job-nan")
        self.document["config"]["learningRate"] = float("nan")
        write_document(self.task_path, self.document)
        with self.assertRaisesRegex(TaskValidationError, "非有限数值"):
            self.parse()

    def test_invalid_command_writes_failed_result_without_candidate(self) -> None:
        self.document["command"] = "python -c arbitrary"
        write_document(self.task_path, self.document)

        code = main(str(self.task_path))

        self.assertEqual(code, EXIT_FAILED)
        result = read_result(self.task_path)
        self.assertEqual(result["status"], "failed")
        self.assertFalse(result["recoverable"])
        self.assertIn("非法字段", result["error"])
        for key in ("candidateTag", "artifactPath", "artifactSha256", "modelfilePath", "modelfileSha256"):
            self.assertIsNone(result[key])
        self.assertFalse((self.task_path.parent / "candidate.gguf").exists())

    def test_task_file_must_have_fixed_name(self) -> None:
        renamed = self.task_path.with_name("forged.json")
        self.task_path.rename(renamed)
        with self.assertRaises(TaskValidationError):
            parse_task(read_task_document(renamed), renamed)


if __name__ == "__main__":
    unittest.main()
