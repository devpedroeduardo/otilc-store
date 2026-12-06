import * as Sentry from '@sentry/nestjs';
import { loadEnv } from '../config/env';
import { beforeBreadcrumb, beforeSend, initSentry, NO_DATA_COLLECTION } from './sentry';

jest.mock('@sentry/nestjs', () => ({ init: jest.fn(), captureException: jest.fn() }));

const DATABASE_URL = 'postgres://u@localhost:5432/db';
// DSN fictício no formato do Sentry: o init está mockado e nada sai para a rede.
const DSN = 'https://chaveficticia@o0.ingest.example.test/1';

type Event = Parameters<typeof beforeSend>[0];

describe('Sentry (spec-040)', () => {
  beforeEach(() => jest.mocked(Sentry.init).mockClear());

  it('sem SENTRY_DSN (ausente ou vazio), o init não é chamado', () => {
    expect(initSentry(loadEnv({ DATABASE_URL }))).toBe(false);
    expect(initSentry(loadEnv({ DATABASE_URL, SENTRY_DSN: '' }))).toBe(false);
    expect(Sentry.init).not.toHaveBeenCalled();
  });

  it('com SENTRY_DSN: sem coleta de dados do cliente, sem tracing, com release e ambiente', () => {
    const env = loadEnv({
      DATABASE_URL,
      SENTRY_DSN: DSN,
      RENDER_GIT_COMMIT: 'abc1234',
      NODE_ENV: 'development',
    });
    expect(initSentry(env)).toBe(true);
    expect(Sentry.init).toHaveBeenCalledTimes(1);
    const options = jest.mocked(Sentry.init).mock.calls[0][0];
    expect(options).toMatchObject({
      dsn: DSN,
      release: 'abc1234',
      environment: 'development',
      tracesSampleRate: 0,
      beforeSend,
      beforeBreadcrumb,
    });
    // Substitui o `sendDefaultPii: false`, que o SDK 11 não tem mais.
    expect(options?.dataCollection).toBe(NO_DATA_COLLECTION);
    expect(NO_DATA_COLLECTION).toMatchObject({
      userInfo: false,
      cookies: false,
      httpHeaders: false,
      httpBodies: [],
      urlQueryParams: false,
    });
  });

  it('SENTRY_DSN inválido derruba o boot sem mostrar o valor', () => {
    expect(() => loadEnv({ DATABASE_URL, SENTRY_DSN: 'nao-e-url-segredo' })).toThrow(/SENTRY_DSN/);
    expect(() => loadEnv({ DATABASE_URL, SENTRY_DSN: 'nao-e-url-segredo' })).not.toThrow(
      /nao-e-url-segredo/,
    );
  });

  it('beforeSend remove cookies, cabeçalhos, corpo, query e usuário, e mascara o resto', () => {
    const event: Event = {
      type: undefined,
      message: 'Falha ao enviar para ana@example.com',
      logentry: { message: 'para %s', params: ['ana@example.com'] },
      request: {
        url: 'https://api.example.test/api/orders?email=ana@example.com',
        method: 'POST',
        cookies: { admin_session: 'cookie-secreto' },
        headers: { authorization: 'Bearer token-secreto', 'x-signature': 'assinatura-secreta' },
        data: { password: 'senha-secreta', customerPhone: '11999990000' },
        query_string: 'email=ana@example.com',
      },
      user: { email: 'ana@example.com', ip_address: '10.0.0.1' },
      exception: { values: [{ type: 'Error', value: 'cliente ana@example.com' }] },
      extra: { payer: { email: 'ana@example.com' }, token: 'token-secreto', orderId: 'p-1' },
      breadcrumbs: [
        {
          category: 'http',
          message: 'GET para ana@example.com',
          data: { url: 'https://x.example.test/a?token=t', body: 'corpo-secreto', status: 200 },
        },
      ],
    };

    const out = beforeSend(event);
    const raw = JSON.stringify(out);
    for (const secret of [
      /cookie-secreto/,
      /token-secreto/,
      /assinatura-secreta/,
      /senha-secreta/,
      /11999990000/,
      /ana@example\.com/,
      /corpo-secreto/,
      /10\.0\.0\.1/,
      /token=t/,
    ]) {
      expect(raw).not.toMatch(secret);
    }
    expect(out.request).toEqual({ url: 'https://api.example.test/api/orders', method: 'POST' });
    expect(out.user).toBeUndefined();
    expect(out.extra).toEqual({ payer: '[redacted]', token: '[redacted]', orderId: 'p-1' });
    expect(out.breadcrumbs?.[0].data).toEqual({ url: 'https://x.example.test/a', status: 200 });
  });

  it('beforeSend tira telefone e credenciais de mensagens, err.message, contexts e tags', () => {
    const leaky =
      'cliente (11) 91234-5678 e 11912345678, Authorization: Bearer teste-bearer-0123456789, ' +
      'access_token=teste-query-token, x-signature: ts=1700000000,v1=teste-assinatura-hex';
    const out = beforeSend({
      type: undefined,
      message: leaky,
      logentry: { message: leaky },
      exception: { values: [{ type: 'Error', value: leaky }] },
      breadcrumbs: [{ category: 'console', message: leaky }],
      extra: { detalhe: leaky },
      contexts: { pagamento: { payerEmail: 'ana@example.com', detalhe: 'cpf 123.456.789-09' } },
      tags: { correlation_id: 'teste-corr-1', job: 'payment-reconciliation', detalhe: leaky },
    });

    const raw = JSON.stringify(out);
    for (const leaked of [
      /91234-5678/,
      /11912345678/,
      /teste-bearer/,
      /teste-query-token/,
      /teste-assinatura-hex/,
      /ana@example\.com/,
      /123\.456\.789-09/,
    ]) {
      expect(raw).not.toMatch(leaked);
    }
    expect(out.exception?.values?.[0].value).toContain('[telefone]');
    expect(out.tags?.correlation_id).toBe('teste-corr-1');
    expect(out.tags?.job).toBe('payment-reconciliation');
    expect(out.contexts?.pagamento).toEqual({ payerEmail: '[redacted]', detalhe: 'cpf [cpf]' });
  });

  it('beforeBreadcrumb tira corpo e query de breadcrumbs de console e HTTP', () => {
    const crumb = beforeBreadcrumb({
      category: 'console',
      message: 'log de b@example.test',
      data: { arguments: ['b@example.test'], 'http.query': 'a=1', request_body: '{}' },
    });
    expect(crumb).toEqual({ category: 'console', message: 'log de [email]', data: {} });
  });
});
