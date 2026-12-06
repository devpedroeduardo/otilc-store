import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Params } from 'nestjs-pino';
import pino, { type DestinationStream, type LoggerOptions } from 'pino';
import type { Options } from 'pino-http';
import type { Env } from '../config/env';
import {
  CORRELATION_HEADER,
  correlationIdOf,
  isHealthCheck,
  mercadoPagoRequestIdOf,
  pathOf,
} from './correlation';
import { REDACT_PATHS, REDACTED, scrubText } from './redact';

/**
 * Opções do pino comuns ao logger da aplicação e ao do boot (main.ts): JSON em todos os ambientes,
 * `redact` dos campos sensíveis e e-mails tirados de toda a linha.
 */
export function basePinoOptions(level: string): LoggerOptions {
  return {
    level,
    timestamp: pino.stdTimeFunctions.isoTime,
    formatters: { level: (label) => ({ level: label }) },
    redact: { paths: REDACT_PATHS, censor: REDACTED },
    serializers: { err: serializeError },
    // Última barreira: o e-mail sai de qualquer campo da linha pronta, inclusive do `msg` que o
    // pino monta a partir de `err.message` depois dos serializers.
    hooks: { streamWrite: scrubText },
  };
}

function serializeError(err: Error): Record<string, unknown> {
  const out = pino.stdSerializers.err(err) as unknown as Record<string, unknown>;
  for (const key of ['message', 'stack'] as const) {
    if (typeof out[key] === 'string') out[key] = scrubText(out[key]);
  }
  return out;
}

type Req = IncomingMessage & { originalUrl?: string };

/**
 * Configuração do nestjs-pino. O log automático de requisição leva só método, caminho sem query,
 * status, duração, id de correlação e user-agent: nunca corpo nem o conjunto de cabeçalhos.
 * Em `NODE_ENV=test`, silencioso, a não ser que o teste passe um `stream` para capturar a saída.
 */
export function loggerParams(env: Env, stream?: DestinationStream): Params {
  const level = env.NODE_ENV === 'test' && !stream ? 'silent' : env.LOG_LEVEL;
  const options: Options<Req, ServerResponse> = {
    ...basePinoOptions(level),
    wrapSerializers: false,
    serializers: {
      err: serializeError,
      req: (req: Req) => ({
        method: req.method,
        path: pathOf(req),
        userAgent: req.headers['user-agent']?.slice(0, 256),
      }),
      res: (res: ServerResponse) => ({ statusCode: res.statusCode }),
    },
    genReqId: (req, res) => {
      const id = correlationIdOf(req);
      res.setHeader(CORRELATION_HEADER, id);
      return id;
    },
    // As linhas de dentro da requisição levam só o id; o log automático leva também `req`.
    quietReqLogger: true,
    customAttributeKeys: { reqId: 'correlationId' },
    customProps: (req) => {
      const mpRequestId = mercadoPagoRequestIdOf(req);
      return mpRequestId ? { mpRequestId } : {};
    },
    customLogLevel: (req, res, err) => {
      if (err || res.statusCode >= 500) return 'error';
      if (res.statusCode >= 400) return 'warn';
      // Health 2xx a cada poucos segundos (Render) não vira log; o 503 continua.
      if (isHealthCheck(req)) return 'silent';
      return 'info';
    },
  };
  return { pinoHttp: stream ? [options, stream] : options };
}

/** Logger do boot, antes de a aplicação existir (falha de configuração, por exemplo). */
export function bootLogger(): pino.Logger {
  return pino(basePinoOptions('info'));
}
