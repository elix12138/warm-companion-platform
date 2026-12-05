import { Injectable } from "@nestjs/common";
import { readFile } from "node:fs/promises";

/**
 * SiliconFlow CosyVoice2 云端声音克隆 TTS
 * 无需本地 GPU：参考音频上传拿 voiceUri → 用 voiceUri 合成。
 * 凭据从环境变量 SILICONFLOW_API_KEY 读取；缺失时调用方应落 blocked，绝不 mock 成功。
 */
@Injectable()
export class SiliconFlowTtsProvider {
  private fetchImpl: typeof fetch = fetch;

  private apiKey(): string | null {
    return process.env.SILICONFLOW_API_KEY?.trim() || null;
  }

  /** 云端是否可用（preflight 用） */
  isAvailable(): boolean {
    return this.apiKey() !== null;
  }

  /** 上传参考音频，返回 voice_uri（克隆声线标识） */
  async uploadVoice(input: {
    audioPath: string;
    modelName?: string;
    baseUrl?: string;
  }): Promise<{ voiceUri: string }> {
    const key = this.apiKey();
    if (!key) throw new Error("SILICONFLOW_API_KEY 未配置");
    const baseUrl = input.baseUrl ?? "https://api.siliconflow.cn";
    const model = input.modelName ?? "FunAudioLLM/CosyVoice2-0.5B";

    const audioBuffer = await readFile(input.audioPath);
    const form = new FormData();
    const blob = new Blob([new Uint8Array(audioBuffer)], { type: "audio/wav" });
    form.append("file", blob, "reference.wav");
    form.append("model", model);

    const response = await this.fetchImpl(`${baseUrl}/v1/uploads/audio/voice`, {
      method: "POST",
      headers: { Authorization: `Bearer ${key}` },
      body: form,
      signal: AbortSignal.timeout(30_000)
    });
    const body = await response.json().catch(() => null) as { voice_uri?: string; message?: string } | null;
    if (!response.ok || !body?.voice_uri) {
      throw new Error(`参考音频上传失败 HTTP ${response.status}：${body?.message ?? "未知"}`);
    }
    return { voiceUri: body.voice_uri };
  }

  /** 用克隆声线合成文本，返回音频二进制（WAV/MP3） */
  async synthesize(input: {
    voiceUri: string;
    text: string;
    modelName?: string;
    baseUrl?: string;
  }): Promise<{ audioBuffer: Buffer; mimeType: string }> {
    const key = this.apiKey();
    if (!key) throw new Error("SILICONFLOW_API_KEY 未配置");
    const baseUrl = input.baseUrl ?? "https://api.siliconflow.cn";
    const model = input.modelName ?? "FunAudioLLM/CosyVoice2-0.5B";

    const response = await this.fetchImpl(`${baseUrl}/v1/audio/speech`, {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model,
        input: input.text.slice(0, 4000),
        voice: input.voiceUri,
        response_format: "wav"
      }),
      signal: AbortSignal.timeout(60_000)
    });
    if (!response.ok) {
      const errBody = await response.json().catch(() => null) as { message?: string } | null;
      throw new Error(`云端 TTS 合成失败 HTTP ${response.status}：${errBody?.message ?? "未知"}`);
    }
    const arrayBuffer = await response.arrayBuffer();
    return {
      audioBuffer: Buffer.from(arrayBuffer),
      mimeType: response.headers.get("content-type") ?? "audio/wav"
    };
  }
}
