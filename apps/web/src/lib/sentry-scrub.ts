import type { ErrorEvent } from '@sentry/nextjs';

/**
 * `beforeSend` compartilhado entre servidor e navegador (spec-041). Nada de cookie, cabeçalho,
 * corpo, query string ou usuário vai ao Sentry, e e-mail, telefone e token somem do texto.
 */

const FILTERED = '[Filtered]';

const SENSITIVE_KEY =
  /pass|senha|secret|token|auth|cookie|session|api[-_]?key|email|e-mail|phone|telefone|celular|cpf|document/i;

const MASKS: [RegExp, string][] = [
  [/\b[\w.+-]+@[\w-]+(?:\.[\w-]+)+\b/g, '[email]'],
  [/\bBearer\s+[\w.~+/=-]+/gi, 'Bearer [token]'],
  [/\bBasic\s+[A-Za-z0-9+/=]{6,}/gi, 'Basic [token]'],
  // Cabeçalho Cookie/Set-Cookie copiado num texto: o valor inteiro sai, com todos os pares.
  [/\b(Set-Cookie|Cookie)(\s{0,3}:\s{0,3})[^\r\n"']{1,4096}/gi, '$1$2[token]'],
  [/\beyJ[\w-]+\.[\w-]+\.[\w-]+/g, '[token]'],
  [/\b(?:sk|pk|rk|whsec)_[A-Za-z0-9_]{8,}/g, '[token]'],
  // Access token do Mercado Pago: APP_USR-<números>-<hex>-<números> ou TEST-<...>.
  [/\b(?:APP_USR|TEST)-[A-Za-z0-9-]{16,}/g, '[token]'],
  [
    // Também `access_token=`, `accessToken:` e JSON (`"token":"valor"`): a chave pode ter prefixo e aspas.
    /(["']?[\w-]{0,64}(?:token|secret|senha|password|passwd|api[-_]?key|authorization|cookie|session)["']?)(\s*[=:]\s*)(["']?)(?!(?:Bearer|Basic)\b)[^\s,;&"']+/gi,
    '$1$2$3[token]',
  ],
  [/\b[A-Fa-f0-9]{32,}\b/g, '[token]'],
  // Segredo opaco longo (token de sessão em base64url, por exemplo). UUID tem 36 e não entra.
  [/\b[A-Za-z0-9_-]{40,}\b/g, '[token]'],
  // CPF com pontuação.
  [/(?<![\w-])\d{3}\.\d{3}\.\d{3}-\d{2}(?![\w-])/g, '[cpf]'],
  // Telefone brasileiro com ou sem DDI, DDD e hífen: 11 91234-5678, +55 (11) 1234-5678, 11912345678.
  [
    /(?<![\w-])(?:\+?55[\s.-]?)?(?:\(?\d{2}\)?[\s.-]?)(?:9[\s.-]?)?\d{4}[\s.-]?\d{4}(?![\w-])/g,
    '[telefone]',
  ],
  // Telefone local sem DDD: 91234-5678 e 1234-5678.
  [/(?<![\w-])9?\d{4}-\d{4}(?![\w-])/g, '[telefone]'],
];

/** Confere os dois dígitos verificadores: um id de 11 dígitos só some se também for um CPF válido. */
function isCpf(digits: string): boolean {
  if (/^(\d)\1{10}$/.test(digits)) return false;
  const nums = [...digits].map(Number);
  const check = (len: number) => {
    const sum = nums.slice(0, len).reduce((acc, n, i) => acc + n * (len + 1 - i), 0);
    const rest = (sum * 10) % 11;
    return rest === 10 ? 0 : rest;
  };
  return check(9) === nums[9] && check(10) === nums[10];
}

const ELEVEN_DIGITS = /(?<![\w.+-])\d{11}(?![\w-])/g;

export function maskText(text: string): string {
  // Primeiro o CPF de 11 dígitos válido; o resto cairia na regra de telefone.
  const first = text.replace(ELEVEN_DIGITS, (digits) => (isCpf(digits) ? '[cpf]' : digits));
  return MASKS.reduce((out, [pattern, replacement]) => out.replace(pattern, replacement), first);
}

function maskDeep(value: unknown, depth = 0): unknown {
  if (typeof value === 'string') return maskText(value);
  if (depth > 8 || value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((item) => maskDeep(item, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    out[key] = SENSITIVE_KEY.test(key) ? FILTERED : maskDeep(item, depth + 1);
  }
  return out;
}

function stripQuery(url: string): string {
  return url.split(/[?#]/)[0] ?? url;
}

/** Tira dado pessoal do evento. Devolve o próprio evento, alterado. */
export function scrubEvent<T extends ErrorEvent>(event: T): T {
  delete event.user;
  delete event.server_name;
  if (event.request) {
    const { method, url } = event.request;
    event.request = {
      ...(method ? { method } : {}),
      ...(url ? { url: maskText(stripQuery(url)) } : {}),
    };
  }
  if (event.transaction) event.transaction = maskText(event.transaction);
  if (event.message) event.message = maskText(event.message);
  if (event.logentry?.message) event.logentry.message = maskText(event.logentry.message);
  if (event.logentry?.params) event.logentry.params = maskDeep(event.logentry.params) as [];
  for (const exception of event.exception?.values ?? []) {
    if (exception.value) exception.value = maskText(exception.value);
  }
  if (event.extra) event.extra = maskDeep(event.extra) as typeof event.extra;
  if (event.contexts) event.contexts = maskDeep(event.contexts) as typeof event.contexts;
  if (event.tags) {
    event.tags = Object.fromEntries(
      Object.entries(event.tags).map(([key, value]) => [
        key,
        key === 'correlation_id' || typeof value !== 'string' ? value : maskText(value),
      ]),
    );
  }
  if (event.breadcrumbs) {
    event.breadcrumbs = event.breadcrumbs.map((crumb) => ({
      category: crumb.category,
      level: crumb.level,
      timestamp: crumb.timestamp,
      type: crumb.type,
      ...(crumb.message ? { message: maskText(crumb.message) } : {}),
    }));
  }
  return event;
}
