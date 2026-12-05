import { MiddlewareConsumer, Module, type NestModule } from "@nestjs/common";
import { APP_GUARD } from "@nestjs/core";
import { ModelProviderRegistry, OllamaEmbeddingProvider } from "@warm/agent-core";
import { PlatformRepository } from "@warm/database";
import { AgentsController } from "./modules/agents.controller.js";
import { SessionsController } from "./modules/sessions.controller.js";
import { ApprovalsController, RunsController } from "./modules/runs.controller.js";
import { RunsService } from "./modules/runs.service.js";
import { PreferencesController } from "./modules/preferences.controller.js";
import { MemoriesTasksController } from "./modules/memories-tasks.controller.js";
import { StudioController } from "./modules/studio.controller.js";
import { ModelConnectionsService } from "./modules/model-connections.service.js";
import { SkillEvaluationsService } from "./modules/skill-evaluations.service.js";
import { KnowledgeController } from "./modules/knowledge.controller.js";
import { KNOWLEDGE_EMBEDDING_FACTORY, KnowledgeService } from "./modules/knowledge.service.js";
import { TrainingController } from "./modules/training.controller.js";
import { PythonTrainingRunner, TRAINING_RUNNER } from "./modules/training-runner.js";
import { TrainingEvaluationsService } from "./modules/training-evaluations.service.js";
import { TrainingService } from "./modules/training.service.js";
import { AccessService, ConsentService } from "./auth/access.service.js";
import { AuditService } from "./auth/audit.service.js";
import { AuthConfig } from "./auth/auth.config.js";
import { AuthController } from "./auth/auth.controller.js";
import { AuthGuard } from "./auth/auth.guard.js";
import { AuthService } from "./auth/auth.service.js";
import { CsrfGuard } from "./auth/csrf.guard.js";
import { PasswordService } from "./auth/password.service.js";
import { PrismaAuthStore } from "./auth/prisma-auth.store.js";
import { SecurityHeadersMiddleware } from "./auth/security-headers.middleware.js";
import { AUTH_STORE } from "./auth/auth.types.js";
import { SsoController } from "./auth/sso.controller.js";
import { SsoService } from "./auth/sso.service.js";
import { OutboxController } from "./modules/outbox.controller.js";
import { OUTBOX_PROVIDER, OutboxService, type OutboxProvider } from "./modules/outbox.service.js";
import { OfficialOutboxProvider } from "./modules/official-outbox.provider.js";
import { WorkController } from "./modules/work.controller.js";
import { WorkService } from "./modules/work.service.js";
import { ChannelsService } from "./modules/channels.service.js";
import { WebhookService } from "./modules/webhook.service.js";
import { QqWebhookController, WechatWebhookController } from "./modules/webhook.controller.js";
import { SiliconFlowTtsProvider } from "./modules/siliconflow-tts.provider.js";
import { InboundMessageService } from "./modules/inbound-message.service.js";
import { EmotionalController } from "./modules/emotional.controller.js";
import { EmotionalService } from "./modules/emotional.service.js";
import { ProactiveController } from "./modules/proactive.controller.js";
import { ProactiveService } from "./modules/proactive.service.js";
import { IncidentService } from "./modules/incident.service.js";
import { ElderController } from "./modules/elder.controller.js";
import { ElderService } from "./modules/elder.service.js";
import { SpeechController } from "./modules/speech.controller.js";
import { SpeechService } from "./modules/speech.service.js";
import { ImprovementsController } from "./modules/improvements.controller.js";
import { ImprovementsService } from "./modules/improvements.service.js";
import { VipController } from "./modules/vip.controller.js";
import { VipService } from "./modules/vip.service.js";
import { TelemetryService } from "./telemetry/telemetry.service.js";
import { McpConnectionsService } from "./modules/mcp-connections.service.js";
import { McpConnectionsController } from "./modules/mcp-connections.controller.js";

const officialOutboxProvider: OutboxProvider = new OfficialOutboxProvider();

@Module({
  controllers: [AuthController, SsoController, AgentsController, SessionsController, RunsController, ApprovalsController, PreferencesController, MemoriesTasksController, StudioController, KnowledgeController, TrainingController, OutboxController, WorkController, EmotionalController, ElderController, SpeechController, ImprovementsController, VipController, ProactiveController, McpConnectionsController, QqWebhookController, WechatWebhookController],
  providers: [
    PlatformRepository,
    AuthConfig,
    PasswordService,
    AuditService,
    { provide: AUTH_STORE, useClass: PrismaAuthStore },
    AuthService,
    SsoService,
    AccessService,
    ConsentService,
    SecurityHeadersMiddleware,
    { provide: APP_GUARD, useClass: AuthGuard },
    { provide: APP_GUARD, useClass: CsrfGuard },
    { provide: ModelProviderRegistry, useFactory: () => new ModelProviderRegistry() },
    {
      provide: KNOWLEDGE_EMBEDDING_FACTORY,
      useFactory: () => (baseUrl: string, model: string) => new OllamaEmbeddingProvider({ baseUrl, model })
    },
    ModelConnectionsService,
    SkillEvaluationsService,
    KnowledgeService,
    { provide: TRAINING_RUNNER, useFactory: () => new PythonTrainingRunner() },
    TrainingEvaluationsService,
    TrainingService,
    { provide: OUTBOX_PROVIDER, useValue: officialOutboxProvider },
    OutboxService,
    WorkService,
    EmotionalService,
    ChannelsService,
    WebhookService,
    SiliconFlowTtsProvider,
    InboundMessageService,
    IncidentService,
    RunsService,
    ElderService,
    SpeechService,
    ImprovementsService,
    VipService,
    ProactiveService,
    TelemetryService,
    McpConnectionsService
  ]
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer.apply(SecurityHeadersMiddleware).forRoutes("*");
  }
}
