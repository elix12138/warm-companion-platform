# 主流 Agent 设计调研

资料核对日期：2026-11-13。本调研用于确定第一阶段工程边界，不代表必须引入对应框架依赖。

## 结论

1. **先做显式、可测试的运行流程。** Anthropic 建议从简单可组合模式开始，并区分预定义 workflow 与自主 agent；本平台因此采用确定性 Run 状态机，而不是首版实现万能自主规划器。
2. **状态持久化是运行底座。** OpenAI Sessions/HITL、LangGraph checkpoint/durable execution、Microsoft Agent Framework 长运行状态和 CrewAI Flow persistence 都将状态恢复视为核心能力。
3. **工具、护栏、追踪和评估需要统一契约。** 本平台先建立 Run、RunEvent、Guardrail 和结构化输出，再逐步增加真实模型与工具，避免事后外挂。
4. **多 Agent 是编排选择，不是平台前提。** 只有出现明确专家边界、独立权限或独立评估需求时才引入 handoff 或 agents-as-tools。
5. **平台能力与应用能力分层。** Dify 的 Agent、Workflow、Knowledge、Publish、Monitor 划分适合作为平台路线参考，但首版只实现有真实垂直闭环的模块。

## 设计对照

| 方案 | 可吸收的设计 | 当前落地 | 暂不复制 |
|---|---|---|---|
| Anthropic Agent Patterns | 简单可组合、workflow/agent 分层、评估闭环 | 显式 Run Engine、MockProvider、核心测试 | 自主长链规划 |
| OpenAI Agents SDK | Agent Loop、session、guardrail、trace、HITL | Session、Run/Event、Guardrail、预留 waiting_approval | 绑定单一供应商 SDK |
| LangGraph | 共享状态、checkpoint、流式、可恢复执行 | 数据库持久化状态与有序事件 | 首版图编辑器和图运行时 |
| Microsoft Agent Framework / AutoGen | Core/AgentChat/Extensions 分层、显式工作流 | contracts/core/adapters/apps 分层 | 锁定旧 AutoGen 运行时 |
| CrewAI | Flow-first、类型化状态、结构化输出 | Zod contracts、状态机、结构化 blocks | 首版多角色自主协作 |
| Dify | 版本发布、应用与运营监控边界 | AgentVersion、Studio 只读观测 | 插件市场与完整运营后台 |
| MCP | 标准工具连接边界 | 后续 ToolExecutor/MCP 适配器 | 无审批的外部副作用 |
| OpenTelemetry | 模型、工具、延迟、token 等观测语义 | 统一 Run/Event 字段，保留 trace 演进位置 | 本地阶段引入完整观测栈 |

## 工程化映射

- **核心轻量**：`agent-core` 不依赖 NestJS、React 或 Prisma，通过 `ModelProvider`、`RunStore` 等端口连接适配器。
- **状态显式**：Run 只能按状态机迁移，终态不可再次执行；事件由 `(runId, seq)` 唯一约束排序。
- **配置版本化**：Session 绑定已发布 AgentVersion，Run 冻结 effectiveProfile，保证历史可解释。
- **跨端契约唯一**：Zod schema 同时约束 API、数据库 JSON 字段和前端 DTO。
- **默认可运行**：MockModelProvider 让开发、测试和界面验收不依赖真实模型密钥或 Docker。
- **安全默认**：文本和代码使用结构化消息块；护栏、用户级记忆和反馈进入主流程，而不是前端补丁。

## 官方来源

- [Anthropic — Building effective agents](https://www.anthropic.com/engineering/building-effective-agents)
- [OpenAI Agents SDK](https://openai.github.io/openai-agents-python/)
- [OpenAI — Agent orchestration](https://openai.github.io/openai-agents-python/multi_agent/)
- [LangGraph overview](https://docs.langchain.com/oss/python/langgraph/overview)
- [Microsoft Agent Framework Overview](https://learn.microsoft.com/en-us/agent-framework/overview/)
- [CrewAI — Production Architecture](https://docs.crewai.com/v1.10.0/en/concepts/production-architecture)
- [Dify — Agent Management Platform](https://dify.ai/)
- [Model Context Protocol — Architecture](https://modelcontextprotocol.io/docs/learn/architecture)
- [OpenTelemetry — GenAI Observability](https://opentelemetry.io/blog/2026/genai-observability/)
- [Microsoft Research — AutoGen v0.4 layered architecture](https://www.microsoft.com/en-us/research/blog/autogen-v0-4-reimagining-the-foundation-of-agentic-ai-for-scale-extensibility-and-robustness/)
