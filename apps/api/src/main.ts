import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import * as Sentry from '@sentry/nestjs';
import { createApp } from './bootstrap';
import { loadEnv } from './config/env';
import { bootLogger } from './observability/logger';
import { initSentry } from './observability/sentry';

async function main(): Promise<void> {
  const env = loadEnv();
  initSentry(env);
  const app = await createApp(env);
  await app.listen(env.PORT);
  new Logger('Bootstrap').log(`API em http://localhost:${env.PORT}/api`);
}

main().catch(async (err: unknown) => {
  bootLogger().fatal({ err }, 'A API não subiu.');
  // Sem SENTRY_DSN não houve init, e as duas chamadas não fazem nada.
  Sentry.captureException(err);
  await Sentry.flush(2000);
  process.exit(1);
});
