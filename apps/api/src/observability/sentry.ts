import * as Sentry from '@sentry/nestjs';
import type { Env } from '../config/env';
import { redactValue, scrubText } from './redact';

type SentryEvent = Parameters<NonNullable<Sentry.NodeOptions['beforeSend']>>[0];
type Breadcrumb = Parameters<NonNullable<Sentry.NodeOptions['beforeBreadcrumb']>>[0];

/** Nada de dado do cliente coletado pelo SDK; o `beforeSend` ainda limpa o que sobrar. */
export const NO_DATA_COLLECTION: NonNullable<Sentry.NodeOptions['dataCollection']> = {
  userInfo: false,
  cookies: false,
  httpHeaders: false,
  httpBodies: [],
  urlQueryParams: false,
  databaseQueryData: false,
  queues: false,
  stackFrameVariables: false,
  genAI: { inputs: false, outputs: false },
  mcp: { inputs: false, outputs: false },
  graphQL: { document: false, variables: false },
};

/**
 * Liga o Sentry só com `SENTRY_DSN`: sem ele, `Sentry.init` não é chamado e nada sai para a rede
 * (dev, testes e CI). As chamadas `captureException` sem init não fazem nada.
 */
export function initSentry(
  env: Env,
  /** Só os testes passam um transporte falso; nada vai para a rede. */
  testing: Pick<Sentry.NodeOptions, 'transport'> = {},
): boolean {
  if (!env.SENTRY_DSN) return false;
  Sentry.init({
    ...testing,
    dsn: env.SENTRY_DSN,
    environment: env.NODE_ENV,
    release: env.RENDER_GIT_COMMIT,
    // O SDK 11 trocou `sendDefaultPii` por `dataCollection`, que por padrão coleta usuário,
    // cookies, cabeçalhos, corpos e query. Aqui tudo fica desligado.
    dataCollection: NO_DATA_COLLECTION,
    tracesSampleRate: 0,
    beforeSend,
    beforeBreadcrumb,
  });
  return true;
}

const withoutQuery = (url: string) => url.split(/[?#]/, 1)[0];

/**
 * Tira do evento cookies, cabeçalhos, corpo, query string e usuário, e passa mensagens, erros e
 * `extra`, `contexts` e `tags` pelo mesmo redact dos logs.
 */
export function beforeSend(event: SentryEvent): SentryEvent {
  if (event.request) {
    delete event.request.cookies;
    delete event.request.headers;
    delete event.request.data;
    delete event.request.query_string;
    if (event.request.url) event.request.url = withoutQuery(event.request.url);
  }
  delete event.user;
  if (event.message) event.message = scrubText(event.message);
  if (event.logentry?.message) event.logentry.message = scrubText(event.logentry.message);
  if (event.logentry?.params) event.logentry.params = redactValue(event.logentry.params) as [];
  for (const exception of event.exception?.values ?? []) {
    if (exception.value) exception.value = scrubText(exception.value);
  }
  if (event.extra) event.extra = redactValue(event.extra) as Record<string, unknown>;
  if (event.contexts) event.contexts = redactValue(event.contexts) as SentryEvent['contexts'];
  if (event.tags) event.tags = redactValue(event.tags) as SentryEvent['tags'];
  if (event.breadcrumbs) {
    event.breadcrumbs = event.breadcrumbs.map((crumb) => beforeBreadcrumb(crumb));
  }
  return event;
}

/** Breadcrumbs de console e HTTP: URL sem query, sem corpo, mensagem e dados pelo redact. */
export function beforeBreadcrumb(crumb: Breadcrumb): Breadcrumb {
  if (crumb.message) crumb.message = scrubText(crumb.message);
  if (crumb.data) {
    const data: Record<string, unknown> = { ...crumb.data };
    for (const key of ['body', 'request_body', 'response_body', 'arguments', 'http.query']) {
      delete data[key];
    }
    if (typeof data.url === 'string') data.url = withoutQuery(data.url);
    crumb.data = redactValue(data) as Record<string, unknown>;
  }
  return crumb;
}

/** Envia ao Sentry com tags (ex.: `correlation_id`, `job`, `run_id`). */
export function reportError(err: unknown, tags: Record<string, string>): void {
  Sentry.captureException(err, { tags });
}
