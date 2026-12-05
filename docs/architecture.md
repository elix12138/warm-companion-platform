# 平台架构与本地运行

## 架构目标

第一阶段是一个可持续演进的模块化单体：共享契约、框架无关 Agent Core、NestJS API、Prisma/SQLite 数据层，以及同一 React 工程中的陪伴端和 Studio。旧 `warm-companion/` 原型保持独立，不作为新平台业务数据源。

```text
React Companion / Studio
          │ HTTP + SSE
          ▼
NestJS API ───────────────┐
          │               │
          ▼               ▼
PlatformRepository    RunEngine
          │               │
          ▼               ├─ CompanionGuardrail
Prisma / SQLite           ├─ ModelProvider 端口 → MockModelProvider
                          └─ RunStore 端口    → PrismaRunStore

@warm/contracts：跨端 Zod Schema 与 DTO
```

## 工程边界

| 目录 | 责任 |
|---|---|
| `packages/contracts` | Agent、Session、Message、Run/Event、人格、偏好、任务等共享 Schema |
| `packages/agent-core` | 状态机、人格合并、护栏、模型与存储端口、Mock 流式生成 |
| `packages/database` | Prisma 模型、迁移、种子、仓储、事务和 RunStore 适配器 |
| `apps/api` | 身份边界、请求校验、事务编排、REST API 与 SSE |
| `apps/web/companion` | 三角色会话、流式消息、成长、任务、反馈、记忆和人格设置 |
| `apps/web/studio` | AgentVersion 配置、Run 快照、输入输出和有序事件时间线 |

Controller 不实现 Agent 推理逻辑，也不散落 Prisma 查询；Agent Core 不引用 Web 或数据库框架。

## 核心领域模型

- `Workspace / User`：本地演示空间与两位演示用户。
- `Agent / AgentVersion`：角色资料、已发布提示词、模型配置和默认人格。
- `Session / Message`：固定 AgentVersion 的会话；消息正文为结构化 `text/code` blocks。
- `Run / RunEvent`：一次执行及其有序事实流；Run 保存 effectiveProfile 快照。
- `IdempotencyRecord`：以 `(userId, key)` 唯一，保存 requestHash 和原 Run。
- `UserAgentPreference / UserAgentLearning`：当前用户的显式覆盖与反馈学习修正。
- `MemoryItem / Feedback / Task`：用户级记忆、反馈和日常事务。

## 三层人格合并

```text
AgentVersion.defaultProfile
  + 当前用户 learnedAdjustment（反馈形成）
  → 应用当前用户显式 override（优先级最高）
  → 每个字段 round 并限制到 0–100
  = effectiveProfile
```

Run 创建时冻结 effectiveProfile。反馈只更新当前用户学习修正，不修改共享 AgentVersion；恢复默认只清除当前用户对当前角色的显式覆盖。

## Run 与事务

```text
queued → preparing → streaming → succeeded
                   ├→ waiting_approval → streaming
                   ├→ cancelled
                   └→ failed
```

1. 发送消息必须携带 `Idempotency-Key`。
2. 用户消息、Run、初始事件和幂等记录在一个事务中创建。
3. 同键同请求返回原 Run；同键不同 requestHash 返回冲突；数据库唯一约束处理并发竞争。
4. RunEngine 先执行护栏，再消费 ModelProvider 的语义增量。
5. RunEvent 按 `(runId, seq)` 排序持久化，SSE 使用 `after` 或 `Last-Event-ID` 重放。
6. 最终助手消息、记忆标注、任务、完成状态和 `run.completed` 在一个事务中提交。
7. `close/heartbeat` 控制事件沿用当前游标，不把浏览器 Last-Event-ID 重置为自动计数。

当前 API 通过 `setImmediate` 在单进程内执行 Run。该方式适合本地闭环，不是分布式任务队列；进程退出后的恢复与多执行者调度属于后续生产化工作。

## 主要 API

所有业务接口使用 `/api` 前缀。本地用户通过 `x-user-id: user-linxia | user-guest` 指定。

| 接口 | 用途 |
|---|---|
| `GET /health`、`GET /agents`、`GET /topics` | 健康检查与角色/话题配置 |
| `GET/POST /sessions`、`GET /sessions/:id` | 会话列表、新建与详情 |
| `POST /sessions/:id/messages` | 幂等创建用户消息和 Run |
| `GET /runs/:id`、`GET /runs/:id/events` | Run 查询与 SSE 事件流 |
| `GET/PATCH /me/agents/:id/preference` | 当前用户人格覆盖与 effectiveProfile |
| `POST /messages/:id/feedback` | 消息反馈与用户级学习 |
| `GET /me/memories`、`DELETE /me/memories/:id` | 记忆列表与用户级软删除 |
| `GET /me/tasks`、`PATCH /tasks/:id` | 任务列表与完成状态 |
| `GET /studio/agents`、`GET /studio/runs`、`GET /studio/runs/:id` | 只读运营观测 |

## 本地启动

要求 Node.js 22 或更高版本。无需 Docker，无需真实模型 Key。

```bash
cd warm-companion-platform
npm install
npm run db:generate
npm run db:migrate
npm run db:seed
npm run dev
```

- 陪伴端：http://localhost:5173/companion
- Studio：http://localhost:5173/studio
- API 健康检查：http://localhost:3001/api/health
- SQLite 文件：`packages/database/prisma/warm.db`

重复执行 seed 会按固定 ID 幂等更新演示基础数据。环境示例见 `.env.example`；数据库包使用自己的 `packages/database/.env`。

## 验证命令

```bash
npm test
npm run lint
npm run build
```

测试覆盖人格合并与隔离、Run 状态机、护栏、结构化输出、SQLite 事务与并发幂等、事件重放、API 垂直闭环和 Studio 快照。前端生产构建位于 `apps/web/dist/`。
