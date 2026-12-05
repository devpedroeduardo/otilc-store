import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { Logger } from '@nestjs/common';
import type { PinoLogger } from 'nestjs-pino';
import { reportError } from './sentry';

interface JobScope {
  job: string;
  runId: string;
}

const scopes = new AsyncLocalStorage<JobScope>();
const fallback = new Logger('Job');
let pino: PinoLogger | undefined;

/** Chamado pelo `createApp`: liga as rodadas ao contexto de log do nestjs-pino. */
export function bindJobLogger(logger: PinoLogger): void {
  pino = logger;
}

/**
 * Roda uma rodada de job num contexto com `job` e um `runId` novo: toda linha de log da rodada,
 * inclusive a dos serviços que ela chama, traz os dois. Nada é logado só por rodar; o erro que
 * escapar da rodada vai para `jobFailed`. Nunca rejeita.
 */
export function runJob(
  job: string,
  round: () => Promise<unknown>,
  logger: Logger = fallback,
): Promise<void> {
  const scope: JobScope = { job, runId: randomUUID() };
  const run = () =>
    scopes.run(scope, async () => {
      try {
        await round();
      } catch (err) {
        jobFailed(logger)(err);
      }
    });
  return pino ? pino.runInContext(run, { bindings: { ...scope }, inherit: true }) : run();
}

/** Falha de rodada: log de erro e Sentry com as tags `job` e `run_id` da rodada atual. */
export function jobFailed(logger: Logger): (err: unknown) => void {
  return (err) => {
    logger.error(err);
    const scope = scopes.getStore();
    reportError(err, scope ? { job: scope.job, run_id: scope.runId } : {});
  };
}
