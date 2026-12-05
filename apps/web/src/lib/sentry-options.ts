import type { Breadcrumb, init } from '@sentry/nextjs';

type InitOptions = NonNullable<Parameters<typeof init>[0]>;
import { scrubEvent } from './sentry-scrub';

/** DSN público da loja. Vazio ou ausente: o Sentry fica desligado e nada sai da máquina. */
export function sentryDsn(): string | undefined {
  return process.env.NEXT_PUBLIC_SENTRY_DSN?.trim() || undefined;
}

// Navegação e chamadas de rede levam URL completa (com query): não entram como breadcrumb.
const DROPPED_CRUMBS = new Set(['navigation', 'fetch', 'xhr', 'console', 'ui.click', 'ui.input']);

export function beforeBreadcrumb(crumb: Breadcrumb): Breadcrumb | null {
  return crumb.category && DROPPED_CRUMBS.has(crumb.category) ? null : crumb;
}

/** Opções comuns de servidor e navegador. Sem tracing, sem replay, sem dado pessoal. */
export function sentryOptions(dsn: string): InitOptions {
  return {
    dsn,
    release: process.env.VERCEL_GIT_COMMIT_SHA || undefined,
    environment: process.env.VERCEL_ENV ?? process.env.NODE_ENV,
    // O @sentry/nextjs 11 trocou `sendDefaultPii` por `dataCollection`, e o padrão novo coleta
    // tudo. Aqui fica tudo desligado; o `beforeSend` ainda limpa o que sobrar.
    dataCollection: {
      userInfo: false,
      cookies: false,
      httpHeaders: false,
      httpBodies: [],
      urlQueryParams: false,
      databaseQueryData: false,
      stackFrameVariables: false,
      graphQL: { document: false, variables: false },
    },
    tracesSampleRate: 0,
    beforeSend: scrubEvent,
    beforeBreadcrumb,
  };
}
