import { sentryDsn } from './sentry-options';

/**
 * Manda o erro das telas de erro ao Sentry, só quando ele está ligado. O SDK entra por import()
 * dinâmico, para não pesar no JS de quem não tem DSN.
 */
export function reportError(error: unknown): void {
  if (!sentryDsn()) return;
  void import('@sentry/nextjs').then((Sentry) => Sentry.captureException(error));
}
