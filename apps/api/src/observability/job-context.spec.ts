import { Injectable, Logger as NestLogger, type INestApplicationContext } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Logger, LoggerModule, PinoLogger } from 'nestjs-pino';
import { captureLogs, type LogCapture } from '../../test/log-capture';
import { loadEnv } from '../config/env';
import { bindJobLogger, jobFailed, runJob } from './job-context';
import { loggerParams } from './logger';
import { reportError } from './sentry';

jest.mock('./sentry', () => ({ reportError: jest.fn() }));

/** Serviço chamado pela rodada: as linhas dele também precisam trazer `job` e `runId`. */
@Injectable()
class Transition {
  private readonly logger = new NestLogger('PaymentTransitionService');
  apply(id: string): void {
    this.logger.log(`Pagamento ${id} conciliado.`);
  }
}

describe('runJob (spec-040)', () => {
  let app: INestApplicationContext;
  let logs: LogCapture;
  let transition: Transition;
  const logger = new NestLogger('PaymentReconciliationService');

  beforeAll(async () => {
    logs = captureLogs();
    const env = loadEnv({ NODE_ENV: 'test', DATABASE_URL: 'postgres://u@localhost:5432/db' });
    const moduleRef = await Test.createTestingModule({
      imports: [LoggerModule.forRoot(loggerParams(env, logs.stream))],
      providers: [Transition],
    }).compile();
    app = moduleRef;
    app.useLogger(app.get(Logger));
    bindJobLogger(await app.resolve(PinoLogger));
    transition = app.get(Transition);
  });
  beforeEach(() => {
    logs.clear();
    jest.mocked(reportError).mockClear();
  });
  afterAll(() => app.close());

  it('toda linha da rodada traz job e o mesmo runId, inclusive a de serviços chamados', async () => {
    await runJob('payment-reconciliation', async () => {
      logger.log('Conciliação: 2 pagamento(s) conferido(s), 0 com falha.');
      await Promise.resolve();
      transition.apply('p-1');
      logger.warn('Conciliação do pagamento p-2 falhou: timeout');
    });

    expect(logs.lines).toHaveLength(3);
    const runIds = new Set(logs.lines.map((l) => l.runId));
    expect(runIds.size).toBe(1);
    for (const line of logs.lines) expect(line.job).toBe('payment-reconciliation');
    expect(logs.lines.map((l) => l.context)).toEqual([
      'PaymentReconciliationService',
      'PaymentTransitionService',
      'PaymentReconciliationService',
    ]);
  });

  it('rodadas diferentes têm runId diferentes, e o contexto não vaza para fora da rodada', async () => {
    await runJob('order-expiration', async () => logger.log('rodada 1'));
    await runJob('order-expiration', async () => logger.log('rodada 2'));
    logger.log('fora de rodada');

    const [first, second, outside] = logs.lines;
    expect(first.runId).toEqual(expect.any(String));
    expect(second.runId).toEqual(expect.any(String));
    expect(first.runId).not.toBe(second.runId);
    expect(outside.job).toBeUndefined();
    expect(outside.runId).toBeUndefined();
  });

  it('rodada sem trabalho não loga nada', async () => {
    await runJob('email-outbox', async () => 0);
    expect(logs.lines).toHaveLength(0);
    expect(reportError).not.toHaveBeenCalled();
  });

  it('falha da rodada: linha de erro com job e runId, e Sentry com as tags job e run_id', async () => {
    const boom = new Error('banco fora do ar');
    await expect(
      runJob(
        'admin-session-cleanup',
        async () => {
          throw boom;
        },
        logger,
      ),
    ).resolves.toBeUndefined();

    expect(logs.lines).toHaveLength(1);
    const [line] = logs.lines;
    expect(line.level).toBe('error');
    expect(line.job).toBe('admin-session-cleanup');
    expect(reportError).toHaveBeenCalledWith(boom, {
      job: 'admin-session-cleanup',
      run_id: line.runId,
    });
  });

  it('jobFailed fora de rodada manda ao Sentry sem tags de job', () => {
    const boom = new Error('x');
    jobFailed(logger)(boom);
    expect(reportError).toHaveBeenCalledWith(boom, {});
  });
});
