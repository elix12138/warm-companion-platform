from __future__ import annotations

import importlib
from pathlib import Path
from typing import Any

from .contract import SpeechTask


def _transcript(value: Any) -> str:
    segments = [value] if isinstance(value, dict) else value
    if not isinstance(segments, list) or not segments:
        raise RuntimeError("FunASR 未返回识别段，拒绝生成 transcript")
    texts: list[str] = []
    for segment in segments:
        if not isinstance(segment, dict) or not isinstance(segment.get("text"), str):
            raise RuntimeError("FunASR 识别段缺少字符串 text，拒绝生成 transcript")
        texts.append(segment["text"])
    return "\n".join(texts)


def run_asr(task: SpeechTask, device: str) -> str:
    if task.input_audio is None:
        raise ValueError("ASR 任务缺少输入音频")
    funasr = importlib.import_module("funasr")
    # 绝对本地目录 + 全局离线环境；不指定任何需要额外下载的 VAD/标点模型。
    model = funasr.AutoModel(
        model=str(task.model),
        device=device,
        disable_update=True,
    )
    generated = model.generate(
        input=str(task.input_audio.path),
        batch_size_s=300,
        disable_pbar=True,
    )
    return _transcript(generated)


def run_tts(task: SpeechTask, device: str, output_path: Path) -> None:
    if task.reference_audio is None or task.reference_text is None or task.text is None:
        raise ValueError("TTS 任务缺少参考音频、referenceText 或 text")
    torch = importlib.import_module("torch")
    torchaudio = importlib.import_module("torchaudio")
    cosyvoice_module = importlib.import_module("cosyvoice.cli.cosyvoice")
    file_utils = importlib.import_module("cosyvoice.utils.file_utils")

    # 本地 CosyVoice 0.5B 模型；16 kHz 参考音频与 referenceText 均用于 zero-shot。
    model = cosyvoice_module.CosyVoice(
        str(task.model),
        load_jit=False,
        load_trt=False,
        fp16=False,
    )
    prompt_speech = file_utils.load_wav(str(task.reference_audio.path), 16000)
    chunks = []
    for generated in model.inference_zero_shot(
        task.text,
        task.reference_text,
        prompt_speech,
        stream=False,
    ):
        if not isinstance(generated, dict) or "tts_speech" not in generated:
            raise RuntimeError("CosyVoice zero-shot 未返回 tts_speech")
        speech = generated["tts_speech"]
        if not torch.is_tensor(speech) or speech.numel() < 1:
            raise RuntimeError("CosyVoice 返回了空音频")
        chunks.append(speech)
    if not chunks:
        raise RuntimeError("CosyVoice 未合成任何音频，拒绝回退普通合成音")
    speech = chunks[0] if len(chunks) == 1 else torch.cat(chunks, dim=-1)
    if not bool(torch.isfinite(speech).all()):
        raise RuntimeError("CosyVoice 输出含非有限采样值")
    sample_rate = int(model.sample_rate)
    if sample_rate < 1:
        raise RuntimeError("CosyVoice sample_rate 无效")
    torchaudio.save(
        str(output_path),
        speech.detach().to(dtype=torch.float32).cpu(),
        sample_rate,
        encoding="PCM_S",
        bits_per_sample=16,
    )
