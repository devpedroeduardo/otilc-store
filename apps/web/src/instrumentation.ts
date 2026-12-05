import * as Sentry from '@sentry/nextjs';
import { REQUEST_ID_HEADER, validRequestId } from '@/lib/correlation';
import { sentryDsn, sentryOptions } from '@/lib/sentry-options';

export async function register() {
  // O servidor liga a leitura do id de correlação às chamadas à API (ver lib/correlation.ts).
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    const { registerRequestIdProvider } = await import('@/lib/request-id');
    registerRequestIdProvider();
  }
  const dsn = sentryDsn();
  // Sem DSN nenhum init é chamado: dev, testes e CI não abrem conexão com o Sentry.
  if (dsn) Sentry.init(sentryOptions(dsn));
}

export const onRequestError = (
  ...[error, request, context]: Parameters<typeof Sentry.captureRequestError>
): void => {
  if (!sentryDsn()) return;
  const raw = request.headers[REQUEST_ID_HEADER];
  const id = validRequestId(Array.isArray(raw) ? raw[0] : raw);
  Sentry.withScope((scope) => {
    if (id) scope.setTag('correlation_id', id);
    Sentry.captureRequestError(error, request, context);
  });
};
