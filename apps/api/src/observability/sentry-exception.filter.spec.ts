import {
  BadRequestException,
  Controller,
  Get,
  NotFoundException,
  ServiceUnavailableException,
  type INestApplication,
} from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import * as Sentry from '@sentry/nestjs';
import { Logger, LoggerModule } from 'nestjs-pino';
import request from 'supertest';
import { captureLogs } from '../../test/log-capture';
import { loadEnv } from '../config/env';
import { loggerParams } from './logger';
import { SentryExceptionFilter } from './sentry-exception.filter';

jest.mock('@sentry/nestjs', () => ({ captureException: jest.fn() }));

@Controller('teste')
class BoomController {
  @Get('erro')
  erro(): never {
    // Exceção não tratada, com dado sensível na mensagem.
    throw new Error('falha inesperada para ana@example.com');
  }

  @Get('vazou')
  vazou(): never {
    // Mensagem de erro com telefone e credenciais, como uma resposta de API externa repetida.
    throw new Error(
      'cliente (11) 91234-5678 recusado: Bearer teste-bearer-0123456789, token=teste-token-cru, ' +
        'ts=1700000000,v1=teste-assinatura-hex',
    );
  }

  @Get('indisponivel')
  indisponivel(): never {
    throw new ServiceUnavailableException();
  }

  @Get('ruim')
  ruim(): never {
    throw new BadRequestException('Pedido inválido.');
  }

  @Get('sumiu')
  sumiu(): never {
    throw new NotFoundException();
  }
}

describe('SentryExceptionFilter (spec-040)', () => {
  let app: INestApplication;
  const logs = captureLogs();

  beforeAll(async () => {
    const env = loadEnv({ NODE_ENV: 'test', DATABASE_URL: 'postgres://u@localhost:5432/db' });
    const moduleRef = await Test.createTestingModule({
      imports: [LoggerModule.forRoot(loggerParams(env, logs.stream))],
      controllers: [BoomController],
    }).compile();
    app = moduleRef.createNestApplication({ bufferLogs: true });
    app.useLogger(app.get(Logger));
    app.useGlobalFilters(new SentryExceptionFilter(app.get(HttpAdapterHost).httpAdapter));
    await app.init();
  });
  beforeEach(() => jest.mocked(Sentry.captureException).mockClear());
  afterAll(() => app.close());

  const http = () => request(app.getHttpServer());

  it('exceção não tratada: 500 com o corpo padrão do Nest e evento com a tag correlation_id', async () => {
    const res = await http()
      .get('/teste/erro')
      .set('x-correlation-id', 'teste-corr-500')
      .expect(500);

    expect(res.body).toEqual({ statusCode: 500, message: 'Internal server error' });
    expect(res.headers['x-request-id']).toBe('teste-corr-500');
    expect(Sentry.captureException).toHaveBeenCalledTimes(1);
    const [err, hint] = jest.mocked(Sentry.captureException).mock.calls[0];
    expect(err).toBeInstanceOf(Error);
    expect(hint).toEqual({ tags: { correlation_id: 'teste-corr-500' } });
  });

  it('HttpException 5xx também vai, com o id gerado pela API', async () => {
    const res = await http().get('/teste/indisponivel').expect(503);
    expect(Sentry.captureException).toHaveBeenCalledTimes(1);
    expect(jest.mocked(Sentry.captureException).mock.calls[0][1]).toEqual({
      tags: { correlation_id: res.headers['x-request-id'] },
    });
  });

  it('4xx não vai ao Sentry e o corpo do erro não muda', async () => {
    const bad = await http().get('/teste/ruim').expect(400);
    expect(bad.body).toEqual({
      statusCode: 400,
      message: 'Pedido inválido.',
      error: 'Bad Request',
    });
    await http().get('/teste/sumiu').expect(404);
    await http().get('/rota-que-nao-existe').expect(404);
    expect(Sentry.captureException).not.toHaveBeenCalled();
  });

  it('a linha de log do 500 tem o id de correlação e não tem o e-mail da mensagem', async () => {
    logs.clear();
    await http().get('/teste/erro').set('x-correlation-id', 'teste-corr-log').expect(500);
    expect(logs.raw()).not.toMatch(/ana@example\.com/);
    const reqLine = logs.lines.find((l) => l.msg === 'request errored' || l.res);
    expect(reqLine?.correlationId).toBe('teste-corr-log');
    expect(reqLine?.level).toBe('error');
  });

  it('a linha de log do 500 não tem telefone nem credencial vindos de err.message', async () => {
    logs.clear();
    await http().get('/teste/vazou').expect(500);
    const raw = logs.raw();
    for (const leaked of [
      /91234-5678/,
      /teste-bearer/,
      /teste-token-cru/,
      /teste-assinatura-hex/,
    ]) {
      expect(raw).not.toMatch(leaked);
    }
    expect(raw).toContain('[telefone]');
  });
});
