import { MockModelProvider } from "./mock-provider.js";
import { OllamaModelProvider, type OllamaConnectionOptions } from "./ollama-provider.js";
import type { ModelProvider } from "./ports.js";

export type OllamaConnectionSettings = Omit<OllamaConnectionOptions, "model">;

export class ModelProviderRegistry {
  constructor(private readonly forceMock = process.env.WARM_MODEL_PROVIDER === "mock") {}

  ollama(options: OllamaConnectionOptions): OllamaModelProvider {
    return new OllamaModelProvider(options);
  }

  resolve(input: {
    provider: string;
    modelName: string;
    connection?: OllamaConnectionSettings | null | undefined;
  }): ModelProvider {
    if (this.forceMock || input.provider === "mock") return new MockModelProvider();
    if (input.provider !== "ollama") throw new Error(`未知模型 Provider：${input.provider}`);
    const connection = input.connection;
    if (!connection) throw new Error("Ollama AgentVersion 未配置模型连接");
    return this.ollama({
      baseUrl: connection.baseUrl,
      model: input.modelName,
      temperature: connection.temperature,
      topP: connection.topP,
      numCtx: connection.numCtx,
      timeoutMs: connection.timeoutMs,
      keepAlive: connection.keepAlive
    });
  }
}
