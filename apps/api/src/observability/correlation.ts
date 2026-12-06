import { randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';

/** Id de correlação aceito de fora (contrato com a spec-041). Fora disso, a API gera um UUID. */
export const CORRELATION_ID = /^[A-Za-z0-9._-]{1,128}$/;

/** Cabeçalho da resposta com o id de correlação. */
export const CORRELATION_HEADER = 'x-request-id';

const MP_WEBHOOK_PATH = '/api/webhooks/mercadopago';
const HEALTH_PATH = '/api/health';

type Request = IncomingMessage & { originalUrl?: string };

/** Caminho sem query string. */
export function pathOf(req: Request): string {
  const url = req.originalUrl ?? req.url ?? '';
  const query = url.indexOf('?');
  return query === -1 ? url : url.slice(0, query);
}

/** O Express não diferencia maiúsculas nem a barra no fim: `/API/Health/` cai na mesma rota. */
function routeOf(req: Request): string {
  return pathOf(req).toLowerCase().replace(/\/+$/, '');
}

export function isMercadoPagoWebhook(req: Request): boolean {
  return routeOf(req) === MP_WEBHOOK_PATH;
}

export function isHealthCheck(req: Request): boolean {
  return routeOf(req) === HEALTH_PATH;
}

function header(req: Request, name: string): string | undefined {
  const value = req.headers[name];
  return typeof value === 'string' ? value : undefined;
}

/**
 * Id de correlação da requisição: `x-correlation-id` e, se não vier, `x-request-id`, só se casar
 * com a regex. No webhook do Mercado Pago o `x-request-id` é do MP (assinatura e idempotência) e o
 * id de correlação é sempre um UUID novo.
 */
export function correlationIdOf(req: Request): string {
  if (isMercadoPagoWebhook(req)) return randomUUID();
  const candidate = header(req, 'x-correlation-id') ?? header(req, 'x-request-id');
  return candidate !== undefined && CORRELATION_ID.test(candidate) ? candidate : randomUUID();
}

/** `x-request-id` do Mercado Pago, só no webhook e só se casar com a regex (nada cru vai ao log). */
export function mercadoPagoRequestIdOf(req: Request): string | undefined {
  if (!isMercadoPagoWebhook(req)) return undefined;
  const value = header(req, 'x-request-id');
  return value !== undefined && CORRELATION_ID.test(value) ? value : undefined;
}
