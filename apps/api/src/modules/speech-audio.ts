import { createHash } from "node:crypto";

export const MAX_SPEECH_AUDIO_BYTES = 25 * 1024 * 1024;
export const MIN_SPEECH_AUDIO_SECONDS = 1;
export const MAX_SPEECH_AUDIO_SECONDS = 120;

export interface Pcm16WavAudio {
  buffer: Buffer;
  hash: string;
  durationMs: number;
  sizeBytes: number;
  sampleRate: number;
  channels: number;
}

export class SpeechAudioValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SpeechAudioValidationError";
  }
}

function invalid(message: string): never {
  throw new SpeechAudioValidationError(message);
}

export function decodeStrictBase64(value: string): Buffer {
  if (!value || value.length % 4 !== 0
    || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) {
    invalid("音频必须是规范 Base64 编码");
  }
  const buffer = Buffer.from(value, "base64");
  if (buffer.toString("base64") !== value) invalid("音频 Base64 编码存在无效填充");
  if (!buffer.length) invalid("音频不能为空");
  if (buffer.length > MAX_SPEECH_AUDIO_BYTES) invalid("音频不能超过 25 MiB");
  return buffer;
}

export function inspectPcm16Wav(buffer: Buffer, options: { enforceDurationLimits?: boolean } = {}): Pcm16WavAudio {
  if (buffer.length > MAX_SPEECH_AUDIO_BYTES) invalid("音频不能超过 25 MiB");
  if (buffer.length < 44 || buffer.toString("ascii", 0, 4) !== "RIFF"
    || buffer.toString("ascii", 8, 12) !== "WAVE") {
    invalid("音频必须是 RIFF/WAVE 文件");
  }
  if (buffer.readUInt32LE(4) !== buffer.length - 8) {
    invalid("WAV RIFF 长度与实际文件大小不一致");
  }

  let offset = 12;
  let format: { channels: number; sampleRate: number; blockAlign: number } | null = null;
  let data: { offset: number; size: number } | null = null;
  while (offset < buffer.length) {
    if (offset + 8 > buffer.length) invalid("WAV chunk 头越界");
    const id = buffer.toString("ascii", offset, offset + 4);
    const size = buffer.readUInt32LE(offset + 4);
    const contentOffset = offset + 8;
    const contentEnd = contentOffset + size;
    if (contentEnd < contentOffset || contentEnd > buffer.length) invalid(`WAV ${id} chunk 越界`);

    if (id === "fmt ") {
      if (format) invalid("WAV 不允许重复 fmt chunk");
      if (data) invalid("WAV fmt chunk 必须位于 data chunk 之前");
      if (size < 16 || size === 17) invalid("WAV fmt chunk 长度无效");
      if (buffer.readUInt16LE(contentOffset) !== 1 || buffer.readUInt16LE(contentOffset + 14) !== 16) {
        invalid("仅支持普通 PCM16 WAV");
      }
      const channels = buffer.readUInt16LE(contentOffset + 2);
      const sampleRate = buffer.readUInt32LE(contentOffset + 4);
      const byteRate = buffer.readUInt32LE(contentOffset + 8);
      const blockAlign = buffer.readUInt16LE(contentOffset + 12);
      if (channels < 1 || sampleRate < 1 || blockAlign !== channels * 2
        || byteRate !== sampleRate * blockAlign) {
        invalid("WAV PCM16 声道、采样率或块对齐无效");
      }
      if (size >= 18) {
        const extensionSize = buffer.readUInt16LE(contentOffset + 16);
        if (extensionSize > size - 18) invalid("WAV fmt 扩展长度越界");
      }
      format = { channels, sampleRate, blockAlign };
    } else if (id === "data") {
      if (data) invalid("WAV 不允许重复 data chunk");
      if (!format) invalid("WAV 缺少前置 fmt chunk");
      data = { offset: contentOffset, size };
    }

    const nextOffset = contentEnd + (size % 2);
    if (nextOffset > buffer.length) invalid("WAV chunk 填充越界");
    offset = nextOffset;
  }

  if (!format || !data) invalid("WAV 必须包含 fmt 和 data chunk");
  if (!data.size || data.size % format.blockAlign !== 0) invalid("WAV PCM 数据为空或帧边界不完整");
  const frames = data.size / format.blockAlign;
  const durationSeconds = frames / format.sampleRate;
  if (options.enforceDurationLimits !== false
    && (durationSeconds < MIN_SPEECH_AUDIO_SECONDS || durationSeconds > MAX_SPEECH_AUDIO_SECONDS)) {
    invalid("WAV 时长必须在 1–120 秒内");
  }
  return {
    buffer,
    hash: createHash("sha256").update(buffer).digest("hex"),
    durationMs: Math.round(durationSeconds * 1000),
    sizeBytes: buffer.length,
    sampleRate: format.sampleRate,
    channels: format.channels
  };
}

export function parsePcm16WavBase64(value: string): Pcm16WavAudio {
  return inspectPcm16Wav(decodeStrictBase64(value));
}
