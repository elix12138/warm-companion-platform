export interface EmbeddingProvider {
  readonly model: string;
  embed(input: string[], abortSignal?: AbortSignal): Promise<number[][]>;
}

export class OllamaEmbeddingProvider implements EmbeddingProvider {
  constructor(
    private readonly options: { baseUrl: string; model: string; timeoutMs?: number },
    private readonly fetchImpl: typeof fetch = globalThis.fetch
  ) {}

  get model() { return this.options.model; }

  async embed(input: string[], abortSignal?: AbortSignal): Promise<number[][]> {
    if (!input.length || input.some((value) => !value.trim())) throw new Error("Embedding 输入不能为空");
    const timeout = AbortSignal.timeout(this.options.timeoutMs ?? 120000);
    const signal = abortSignal ? AbortSignal.any([abortSignal, timeout]) : timeout;
    try {
      const response = await this.fetchImpl(`${this.options.baseUrl.replace(/\/+$/, "")}/api/embed`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model: this.options.model, input }),
        signal
      });
      if (!response.ok) {
        const detail = await response.text();
        throw new Error(`Ollama Embedding HTTP ${response.status}${detail ? `：${detail.slice(0, 500)}` : ""}`);
      }
      const body = await response.json() as { embeddings?: unknown };
      if (!Array.isArray(body.embeddings) || body.embeddings.length !== input.length) {
        throw new Error("Ollama Embedding 响应数量不匹配");
      }
      return body.embeddings.map((vector) => {
        if (!Array.isArray(vector) || !vector.length || vector.some((value) => typeof value !== "number" || !Number.isFinite(value))) {
          throw new Error("Ollama Embedding 响应包含无效向量");
        }
        return vector as number[];
      });
    } catch (error) {
      if (abortSignal?.aborted) throw new Error("Embedding 请求已取消");
      if (timeout.aborted) throw new Error("Embedding 请求超时");
      throw error;
    }
  }
}
