from __future__ import annotations

import json
import wave
from pathlib import Path


def write_pcm_wav(
    path: Path,
    *,
    seconds: float = 1.0,
    sample_rate: int = 16000,
    sample_width: int = 2,
) -> None:
    frame_count = int(seconds * sample_rate)
    with wave.open(str(path), "wb") as handle:
        handle.setnchannels(1)
        handle.setsampwidth(sample_width)
        handle.setframerate(sample_rate)
        handle.writeframes(b"\x00" * frame_count * sample_width)


def write_document(path: Path, document: dict) -> None:
    path.write_text(json.dumps(document, ensure_ascii=False, indent=2), encoding="utf-8")


def make_task(root: Path, kind: str = "asr", artifact_id: str = "artifact-test") -> tuple[dict, Path]:
    output_dir = root / artifact_id
    output_dir.mkdir()
    model = root / f"{artifact_id}-model"
    model.mkdir()
    document = {
        "schemaVersion": 1,
        "artifactId": artifact_id,
        "kind": kind,
        "outputDir": str(output_dir),
        "resultPath": str(output_dir / "result.json"),
        "model": str(model),
        "device": "cpu",
    }
    if kind == "asr":
        input_audio = root / f"{artifact_id}-input.wav"
        write_pcm_wav(input_audio)
        document["inputAudioPath"] = str(input_audio)
    else:
        reference_audio = root / f"{artifact_id}-reference.wav"
        write_pcm_wav(reference_audio)
        document.update({
            "referenceAudioPath": str(reference_audio),
            "referenceText": "这是参考音频的文字。",
            "text": "需要由真实 CosyVoice 合成的文字。",
            "outputAudioPath": str(output_dir / "speech.wav"),
        })
    task_path = output_dir / "task.json"
    write_document(task_path, document)
    return document, task_path


def read_result(task_path: Path) -> dict:
    return json.loads(task_path.with_name("result.json").read_text(encoding="utf-8"))
