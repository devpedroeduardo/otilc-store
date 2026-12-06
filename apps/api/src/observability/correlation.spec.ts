import type { IncomingMessage } from 'node:http';
import {
  CORRELATION_ID,
  correlationIdOf,
  isHealthCheck,
  isMercadoPagoWebhook,
  mercadoPagoRequestIdOf,
  pathOf,
} from './correlation';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function req(url: string, headers: Record<string, string | string[]> = {}): IncomingMessage {
  return { url, originalUrl: url, headers } as unknown as IncomingMessage;
}

describe('id de correlação (spec-040)', () => {
  it('aceita x-correlation-id antes de x-request-id, se casar com a regex', () => {
    expect(
      correlationIdOf(
        req('/api/orders', { 'x-correlation-id': 'teste-corr-1', 'x-request-id': 'outro' }),
      ),
    ).toBe('teste-corr-1');
    expect(correlationIdOf(req('/api/orders', { 'x-request-id': 'web.req_9' }))).toBe('web.req_9');
  });

  it('sem cabeçalho, ou com id fora da regex, gera um UUID novo', () => {
    const invalid = ['a\nb', 'a b', 'x'.repeat(129), '', 'id;drop', 'ação'];
    for (const value of invalid) {
      const id = correlationIdOf(req('/api/orders', { 'x-correlation-id': value }));
      expect(id).toMatch(UUID);
    }
    expect(correlationIdOf(req('/api/orders'))).toMatch(UUID);
    // Cabeçalho repetido chega como array: não é aceito.
    expect(correlationIdOf(req('/api/orders', { 'x-request-id': ['a', 'b'] }))).toMatch(UUID);
    expect(CORRELATION_ID.test('x'.repeat(128))).toBe(true);
  });

  it('no webhook do Mercado Pago, o x-request-id é do MP e a correlação é sempre um UUID novo', () => {
    const mp = req('/api/webhooks/mercadopago?data.id=1&type=order', {
      'x-request-id': 'mp-req-1',
      'x-correlation-id': 'teste-corr-1',
    });
    expect(isMercadoPagoWebhook(mp)).toBe(true);
    const id = correlationIdOf(mp);
    expect(id).toMatch(UUID);
    expect(id).not.toBe('mp-req-1');
    expect(id).not.toBe('teste-corr-1');
    expect(mercadoPagoRequestIdOf(mp)).toBe('mp-req-1');
    // Fora da regex, o id do MP não vai cru para o log.
    expect(
      mercadoPagoRequestIdOf(req('/api/webhooks/mercadopago', { 'x-request-id': 'a\nb' })),
    ).toBeUndefined();
    expect(mercadoPagoRequestIdOf(req('/api/orders', { 'x-request-id': 'mp-req-1' }))).toBe(
      undefined,
    );
  });

  it('reconhece as rotas como o Express (maiúsculas e barra no fim) e tira a query do caminho', () => {
    expect(isMercadoPagoWebhook(req('/API/Webhooks/MercadoPago/'))).toBe(true);
    expect(isHealthCheck(req('/api/health/?x=1'))).toBe(true);
    expect(isHealthCheck(req('/api/healthz'))).toBe(false);
    expect(pathOf(req('/api/products?email=a@example.com'))).toBe('/api/products');
  });
});
