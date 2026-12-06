import { Body, Controller, Post, type INestApplication } from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import * as Sentry from '@sentry/nestjs';
import { Logger, LoggerModule } from 'nestjs-pino';
import request from 'supertest';
import { captureLogs } from '../../test/log-capture';
import { loadEnv } from '../config/env';
import { loggerParams } from './logger';
import { initSentry } from './sentry';
import { SentryExceptionFilter } from './sentry-exception.filter';

/**
 * SDK real do Sentry com um transporte falso (nada sai para a rede): prova que o evento de um 5xx
 * sai sem cookie, cabeçalho, corpo, query nem usuário, com `dataCollection` desligado no lugar do
 * `sendDefaultPii: false` que o SDK 11 não tem mais.
 */
@Controller('teste')
class BoomController {
  @Post('erro')
  erro(@Body() body: { password?: string }): never {
    throw new Error(`falha ao salvar ${body.password ? 'com senha' : 'sem senha'}`);
  }
}

describe('evento do Sentry de um 5xx (spec-040, SDK real com transporte falso)', () => {
  let app: INestApplication;
  const envelopes: string[] = [];

  beforeAll(async () => {
    const env = loadEnv({
      NODE_ENV: 'test',
      DATABASE_URL: 'postgres://u@localhost:5432/db',
      SENTRY_DSN: 'https://chaveficticia@o0.ingest.example.test/1',
    });
    const started = initSentry(env, {
      transport: () => ({
        send: async (envelope) => {
          envelopes.push(JSON.stringify(envelope));
          return {};
        },
        flush: async () => true,
      }),
    });
    expect(started).toBe(true);

    const moduleRef = await Test.createTestingModule({
      imports: [LoggerModule.forRoot(loggerParams(env, captureLogs().stream))],
      controllers: [BoomController],
    }).compile();
    app = moduleRef.createNestApplication({ bufferLogs: true });
    app.useLogger(app.get(Logger));
    app.useGlobalFilters(new SentryExceptionFilter(app.get(HttpAdapterHost).httpAdapter));
    await app.init();
  });
  afterAll(async () => {
    await app.close();
    await Sentry.close(2000);
  });

  it('o evento chega com a tag correlation_id e nada sensível da requisição', async () => {
    await request(app.getHttpServer())
      .post('/teste/erro?email=ana@example.com&token=token-na-query')
      .set('x-correlation-id', 'teste-corr-sentry')
      .set('Authorization', 'Bearer token-no-cabecalho')
      .set('Cookie', 'admin_session=cookie-de-sessao')
      .set('x-signature', 'ts=1,v1=assinatura-secreta')
      .send({ password: 'senha-no-corpo', customerEmail: 'ana@example.com', phone: '11999990000' })
      .expect(500);
    await Sentry.flush(2000);

    // Além do evento, o SDK pode mandar outros itens (sessão, relatório do cliente): todos entram
    // na busca por dado sensível.
    const raw = envelopes.join('\n');
    for (const secret of [
      /ana@example\.com/,
      /token-na-query/,
      /token-no-cabecalho/,
      /cookie-de-sessao/,
      /assinatura-secreta/,
      /senha-no-corpo/,
      /11999990000/,
    ]) {
      expect(raw).not.toMatch(secret);
    }

    type Item = [{ type: string }, Record<string, unknown>];
    const events = envelopes
      .flatMap((text) => (JSON.parse(text) as [unknown, Item[]])[1])
      .filter(([header]) => header.type === 'event')
      .map(([, payload]) => payload);
    expect(events).toHaveLength(1);
    const [event] = events;
    expect((event.tags as Record<string, string>).correlation_id).toBe('teste-corr-sentry');
    expect(event.user).toBeUndefined();
    const req = (event.request ?? {}) as Record<string, unknown>;
    for (const field of ['cookies', 'headers', 'data', 'query_string']) {
      expect(req[field]).toBeUndefined();
    }
  });
});
