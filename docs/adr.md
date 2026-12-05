# 架构决策记录

## ADR-001：新建工程，保留旧原型

**状态：已接受**

新建 `warm-companion-platform/`，旧 `warm-companion/` 继续作为独立静态原型。这样可复用已验证的角色语义和视觉方向，同时避免本地状态、`innerHTML` 输出和单机数据结构约束新平台。

## ADR-002：模块化单体优先于微服务

**状态：已接受**

使用 npm workspaces 组织 contracts、agent-core、database、api 和 web。第一阶段以单 API 进程运行，通过包边界和仓储端口隔离职责。暂不引入服务发现、消息总线、Kubernetes 和分布式事务。

## ADR-003：显式 Run 状态机与端口适配

**状态：已接受**

RunEngine 负责确定性编排，ModelProvider 和 RunStore 是框架无关端口。MockModelProvider 与 PrismaRunStore 是首版适配器。状态迁移由核心状态机校验，数据库条件更新防止非法并发覆盖。

取舍：不直接引入 LangGraph、AutoGen 或 CrewAI 运行时，降低首版依赖和调试成本；未来复杂 Flow 可通过新适配器或独立编排模块演进。

## ADR-004：共享 Zod 契约与结构化消息块

**状态：已接受**

跨端 DTO 由 `@warm/contracts` 统一定义，数据库 JSON 字段读取时进行 Schema 校验。助手输出采用 `text/code` blocks，不使用 HTML 字符串作为消息协议。

## ADR-005：人格采用默认值、学习修正、显式覆盖三层合并

**状态：已接受**

共享默认人格来自 AgentVersion；反馈形成当前用户 learnedAdjustment；用户滑杆形成当前用户 override 并具有最高优先级。合并结果逐字段限制到 0–100，Run 创建时冻结快照。

反馈不能修改共享默认人格，恢复默认只清除当前用户对当前角色的显式覆盖，从而避免跨用户、跨角色污染。

## ADR-006：SQLite 仅用于本地第一阶段

**状态：已接受**

Prisma/SQLite 让平台在无 Docker 环境直接运行。事务和唯一约束仍作为真实领域边界实现，而不是只写内存 Mock。

SQLite 单写入者和单进程执行模型不承担生产并发承诺。生产化需迁移 PostgreSQL，并重新验证字段类型、锁、事务、迁移和回滚，不宣称零成本切换。

## ADR-007：数据库幂等与有序事件是最终一致性边界

**状态：已接受**

消息接口强制 Idempotency-Key，以 requestHash 检测同键不同请求，以 `(userId, key)` 唯一约束处理并发。RunEvent 以 `(runId, seq)` 唯一并排序，完成事务同时提交输出、记忆、任务和最终事件。

SSE 支持 after/Last-Event-ID 重放。close 和 heartbeat 使用当前事件游标，避免框架自动补充的 id 将客户端游标回退。

## ADR-008：单进程异步执行仅作本地适配器

**状态：已接受**

首版通过 `setImmediate` 避免消息请求阻塞，并在同一进程执行 Run。该选择足够支撑本地流式闭环，但不提供进程崩溃恢复、分布式租约或横向扩展。

只有出现真实异步负载和恢复需求后，才引入持久化队列/worker，并设计执行租约、心跳、重试和外部动作幂等。

## ADR-009：陪伴端与 Studio 共用一个 Web 工程

**状态：已接受**

React/Vite 内通过 `/companion` 和 `/studio` 划分两个界面，共享请求层、契约和设计基础。首版不增加微前端、独立构建链或空白 Dashboard。Studio 只展示真实 AgentVersion、Run 和事件数据。

## ADR-010：先建立安全边界，再逐步开放能力

**状态：已接受**

第一阶段不执行外部工具副作用；危机输入返回安全支持并记录 guardrail.triggered；用户记忆可删除；React 默认转义输出。真实模型、工具、Markdown、附件和公网认证都需在对应阶段重新进行安全评审，不能沿用本地 demo 的安全假设。
