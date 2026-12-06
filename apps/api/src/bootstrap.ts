import type { INestApplication } from '@nestjs/common';
import { HttpAdapterHost, NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import helmet from 'helmet';
import { Logger, PinoLogger } from 'nestjs-pino';
import type { DestinationStream } from 'pino';
import { AppModule } from './app.module';
import type { Env } from './config/env';
import { bindJobLogger } from './observability/job-context';
import { SentryExceptionFilter } from './observability/sentry-exception.filter';

export interface CreateAppOptions {
  /** Destino do log JSON. Só os testes que capturam a saída passam um (spec-040). */
  logStream?: DestinationStream;
}

/** Monta a aplicação. Usado pelo main.ts e pelos testes de integração. */
export async function createApp(
  env: Env,
  options: CreateAppOptions = {},
): Promise<INestApplication> {
  const app = await NestFactory.create<NestExpressApplication>(
    AppModule.register(env, options.logStream),
    { bufferLogs: true },
  );
  // Log em JSON (pino, spec-040): os `new Logger(...)` do Nest passam a sair por ele.
  app.useLogger(app.get(Logger));
  bindJobLogger(await app.resolve(PinoLogger));
  app.useGlobalFilters(new SentryExceptionFilter(app.get(HttpAdapterHost).httpAdapter));
  app.use(helmet());
  app.enableCors({ origin: env.WEB_ORIGIN, methods: ['GET', 'POST'] });
  app.disable('x-powered-by');
  // Atrás de um proxy (Render, Railway), o IP real do cliente vem no X-Forwarded-For.
  app.set('trust proxy', 1);
  app.useBodyParser('json', { limit: '20kb' });
  app.setGlobalPrefix('api');
  app.enableShutdownHooks();
  return app;
}
