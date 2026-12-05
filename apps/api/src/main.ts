import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import { AppModule } from "./app.module.js";
import { RunsService } from "./modules/runs.service.js";
import { TrainingService } from "./modules/training.service.js";
import { AuthConfig } from "./auth/auth.config.js";

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  app.setGlobalPrefix("api");
  const authConfig = app.get(AuthConfig);
  app.enableCors({
    origin: authConfig.appOrigin,
    credentials: true,
    allowedHeaders: [
      "Content-Type", "Idempotency-Key", "Last-Event-ID",
      ...(authConfig.allowTestHeaders ? ["x-user-id"] : [])
    ]
  });
  app.enableShutdownHooks();
  await app.listen(Number(process.env.PORT ?? 3001));
  await app.get(RunsService).recover();
  await app.get(TrainingService).recoverInterrupted();
}

void bootstrap();
