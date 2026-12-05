/** Campos mascarados em qualquer log e no Sentry (spec-040). */
export const SENSITIVE_KEYS = [
  'authorization',
  'cookie',
  'set-cookie',
  'x-signature',
  'password',
  'senha',
  'token',
  'accessToken',
  'access_token',
  'customer_email',
  'customerEmail',
  'customer_phone',
  'customerPhone',
  'email',
  'phone',
  'payer',
] as const;

export const REDACTED = '[redacted]';

const keyPath = (key: string) => (/^[A-Za-z_$][\w$]*$/.test(key) ? `.${key}` : `["${key}"]`);

/** Caminhos do `redact` do pino: o campo na raiz e aninhado um nível (`*.email`). */
export const REDACT_PATHS: string[] = SENSITIVE_KEYS.flatMap((key) => {
  const path = keyPath(key);
  return [path.startsWith('.') ? path.slice(1) : path, `*${path}`];
});

const SENSITIVE = new Set<string>(SENSITIVE_KEYS.map((k) => k.toLowerCase()));

/** E-mail dentro de texto livre. Partes limitadas e rótulos sem ponto: sem backtracking caro. */
const EMAIL_IN_TEXT = /[\w.%+-]{1,64}@[\w-]{1,63}(?:\.[\w-]{1,63}){1,8}/g;

/** Troca qualquer e-mail do texto por `[email]`. */
export function scrubText(text: string): string {
  return text.replace(EMAIL_IN_TEXT, '[email]');
}

/** `pedro@example.com` → `p***@example.com`. Para o operador reconhecer sem ver o endereço. */
export function maskEmail(email: string): string {
  const at = email.lastIndexOf('@');
  if (at < 1) return '***';
  return `${email[0]}***${email.slice(at)}`;
}

/**
 * Cópia do valor com os campos sensíveis mascarados (em qualquer profundidade, sem diferenciar
 * maiúsculas) e os e-mails tirados do texto. Usado no Sentry, onde não há o `redact` do pino.
 */
export function redactValue(value: unknown, depth = 0): unknown {
  if (typeof value === 'string') return scrubText(value);
  if (value === null || typeof value !== 'object') return value;
  if (depth >= 8) return REDACTED;
  if (Array.isArray(value)) return value.map((item) => redactValue(item, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    out[key] = SENSITIVE.has(key.toLowerCase()) ? REDACTED : redactValue(item, depth + 1);
  }
  return out;
}
