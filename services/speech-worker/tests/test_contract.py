from __future__ import annotations

import copy
import json
import tempfile
import unittest
from pathlib import Path

from support import make_task, write_document, write_pcm_wav
from speech_worker.contract import (
    MAX_AUDIO_BYTES,
    MAX_TASK_BYTES,
    TaskValidationError,
    parse_task,
    read_task_document,
)


class SpeechTaskContractTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temporary = tempfile.TemporaryDirectory()
        self.root = Path(self.temporary.name)
        self.document, self.task_path = make_task(self.root)

    def tearDown(self) -> None:
        self.temporary.cleanup()

    def parse(self):
        return parse_task(read_task_document(self.task_path), self.task_path)

    def test_valid_asr_task_hashes_actual_pcm_input(self) -> None:
        task = self.parse()

        self.assertEqual(task.artifact_id, "artifact-test")
        self.assertEqual(task.kind, "asr")
        self.assertEqual(task.device, "cpu")
        self.assertEqual(task.input_audio.duration_ms, 1000)
        self.assertEqual(task.input_audio.sample_rate, 16000)
        self.assertEqual(len(task.input_audio.audio_hash), 64)
        self.assertEqual(len(task.fingerprint), 64)

    def test_valid_tts_task_requires_reference_and_fixed_output(self) -> None:
        document, task_path = make_task(self.root, "tts", "artifact-tts")
        task = parse_task(read_task_document(task_path), task_path)

        self.assertEqual(task.reference_audio.sample_rate, 16000)
        self.assertEqual(task.reference_text, document["referenceText"])
        self.assertEqual(task.text, document["text"])
        self.assertEqual(task.output_audio_path, task.output_dir / "speech.wav")

    def test_unknown_missing_and_cross_kind_fields_are_rejected(self) -> None:
        mutations = [
            lambda value: value.update({"command": "arbitrary"}),
            lambda value: value.update({"referenceText": "wrong kind"}),
            lambda value: value.pop("inputAudioPath"),
            lambda value: value.pop("model"),
        ]
        for mutate in mutations:
            with self.subTest(mutate=mutate):
                document = copy.deepcopy(self.document)
                mutate(document)
                write_document(self.task_path, document)
                with self.assertRaises(TaskValidationError):
                    self.parse()

        document, task_path = make_task(self.root, "tts", "artifact-cross-kind")
        document["inputAudioPath"] = document["referenceAudioPath"]
        write_document(task_path, document)
        with self.assertRaisesRegex(TaskValidationError, "非法字段"):
            parse_task(read_task_document(task_path), task_path)

    def test_duplicate_keys_nan_and_oversized_task_are_rejected(self) -> None:
        raw = self.task_path.read_text(encoding="utf-8")
        self.task_path.write_text(
            raw.replace(
                '"artifactId": "artifact-test"',
                '"artifactId": "artifact-test", "artifactId": "forged"',
                1,
            ),
            encoding="utf-8",
        )
        with self.assertRaisesRegex(TaskValidationError, "重复字段"):
            self.parse()

        self.document["schemaVersion"] = float("nan")
        write_document(self.task_path, self.document)
        with self.assertRaisesRegex(TaskValidationError, "非有限数值"):
            self.parse()

        self.task_path.write_bytes(b" " * (MAX_TASK_BYTES + 1))
        with self.assertRaisesRegex(TaskValidationError, "1 MiB"):
            self.parse()

    def test_artifact_device_and_model_contract_are_strict(self) -> None:
        invalid_values = [
            ("artifactId", "../escape"),
            ("artifactId", ".hidden"),
            ("artifactId", "has space"),
            ("artifactId", "slash/value"),
            ("device", "gpu"),
            ("device", True),
            ("model", "relative/model"),
            ("schemaVersion", True),
        ]
        for field, value in invalid_values:
            with self.subTest(field=field, value=value):
                document = copy.deepcopy(self.document)
                document[field] = value
                write_document(self.task_path, document)
                with self.assertRaises(TaskValidationError):
                    self.parse()

    def test_output_and_result_paths_cannot_escape(self) -> None:
        mutations = [
            ("outputDir", str(self.root)),
            ("outputDir", "relative/artifact-test"),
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

    def test_input_must_be_wav_pcm_within_size_and_duration_limits(self) -> None:
        cases = ("extension", "not-wave", "short", "long", "oversized")
        for case in cases:
            with self.subTest(case=case):
                document, task_path = make_task(self.root, "asr", f"artifact-{case}")
                audio = Path(document["inputAudioPath"])
                if case == "extension":
                    renamed = audio.with_suffix(".mp3")
                    audio.rename(renamed)
                    document["inputAudioPath"] = str(renamed)
                elif case == "not-wave":
                    audio.write_bytes(b"not a wave file")
                elif case == "short":
                    write_pcm_wav(audio, seconds=0.5)
                elif case == "long":
                    write_pcm_wav(audio, seconds=120.5)
                elif case == "oversized":
                    with audio.open("r+b") as handle:
                        handle.truncate(MAX_AUDIO_BYTES + 1)
                write_document(task_path, document)
                with self.assertRaises(TaskValidationError):
                    parse_task(read_task_document(task_path), task_path)

    def test_tts_reference_must_be_16k_and_output_is_fixed_speech_wav(self) -> None:
        document, task_path = make_task(self.root, "tts", "artifact-reference-8k")
        write_pcm_wav(Path(document["referenceAudioPath"]), sample_rate=8000)
        write_document(task_path, document)
        with self.assertRaisesRegex(TaskValidationError, "16 kHz"):
            parse_task(read_task_document(task_path), task_path)

        for index, output in enumerate((
            self.root / "speech.wav",
            self.root / "artifact-output-paths" / "other.wav",
            "relative/speech.wav",
        )):
            with self.subTest(output=output):
                document, task_path = make_task(self.root, "tts", f"artifact-output-{index}")
                document["outputAudioPath"] = str(output)
                write_document(task_path, document)
                with self.assertRaises(TaskValidationError):
                    parse_task(read_task_document(task_path), task_path)

    def test_non_object_and_wrong_fixed_task_name_are_rejected(self) -> None:
        self.task_path.write_text("[]", encoding="utf-8")
        with self.assertRaisesRegex(TaskValidationError, "顶层"):
            read_task_document(self.task_path)

        document, task_path = make_task(self.root, "asr", "artifact-renamed")
        renamed = task_path.with_name("forged.json")
        task_path.rename(renamed)
        with self.assertRaises(TaskValidationError):
            parse_task(read_task_document(renamed), renamed)


if __name__ == "__main__":
    unittest.main()
