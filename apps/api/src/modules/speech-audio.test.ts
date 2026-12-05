import { describe, expect, it } from "vitest";
import { inspectPcm16Wav, parsePcm16WavBase64, SpeechAudioValidationError } from "./speech-audio.js";

function pcm16Wav(durationMs = 1000) {
  const sampleRate = 16000;
  const frames = Math.round(sampleRate * durationMs / 1000);
  const data = Buffer.alloc(frames * 2);
  const buffer = Buffer.alloc(44 + data.length);
  buffer.write("RIFF", 0, "ascii");
  buffer.writeUInt32LE(buffer.length - 8, 4);
  buffer.write("WAVE", 8, "ascii");
  buffer.write("fmt ", 12, "ascii");
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write("data", 36, "ascii");
  buffer.writeUInt32LE(data.length, 40);
  data.copy(buffer, 44);
  return buffer;
}

describe("speech-audio", () => {
  it("解析规范 PCM16 WAV 并计算真实哈希和时长", () => {
    const wav = pcm16Wav();
    const audio = parsePcm16WavBase64(wav.toString("base64"));
    expect(audio.buffer.equals(wav)).toBe(true);
    expect(audio.durationMs).toBe(1000);
    expect(audio.sizeBytes).toBe(wav.length);
    expect(audio.hash).toMatch(/^[a-f0-9]{64}$/);
  });

  it("拒绝非规范 Base64", () => {
    const encoded = pcm16Wav().toString("base64");
    expect(() => parsePcm16WavBase64(encoded.slice(0, -2))).toThrow(SpeechAudioValidationError);
    expect(() => parsePcm16WavBase64(`${encoded.slice(0, 20)}\n${encoded.slice(20)}`)).toThrow(SpeechAudioValidationError);
  });

  it("拒绝非 PCM 格式", () => {
    const wav = pcm16Wav();
    wav.writeUInt16LE(3, 20);
    expect(() => inspectPcm16Wav(wav)).toThrow("仅支持普通 PCM16 WAV");
  });

  it("拒绝 data chunk 越界", () => {
    const wav = pcm16Wav();
    wav.writeUInt32LE(wav.length, 40);
    expect(() => inspectPcm16Wav(wav)).toThrow("chunk 越界");
  });

  it("拒绝超出 1–120 秒的录音", () => {
    expect(() => inspectPcm16Wav(pcm16Wav(500))).toThrow("1–120 秒");
  });
});
