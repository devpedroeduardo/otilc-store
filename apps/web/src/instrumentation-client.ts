import { sentryDsn, sentryOptions } from '@/lib/sentry-options';

const dsn = sentryDsn();
// Sem DSN nenhum init é chamado e o SDK nem é baixado: ele entra por import() dinâmico, fora do
// JS que toda página carrega. Sem Session Replay (nenhuma integração de replay) e sem tracing.
// Erros do navegador vão sem id de correlação. Um erro antes de o SDK carregar não é capturado.
if (dsn) {
  void import('@sentry/nextjs').then((Sentry) => {
    Sentry.init({
      ...sentryOptions(dsn),
      replaysSessionSampleRate: 0,
      replaysOnErrorSampleRate: 0,
    });
  });
}
