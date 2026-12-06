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
  'payerFirstName',
  'payerEmail',
  'cpf',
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

/** `Authorization: Bearer <x>` ou `Basic <x>` em texto. */
const AUTH_SCHEME_IN_TEXT = /\b([Bb]earer|BEARER|Basic)\s+[A-Za-z0-9._~+/=-]{8,2048}/g;

/** `x-signature` do Mercado Pago (`ts=...,v1=...`), com ou sem o nome do cabeçalho. */
const SIGNATURE_IN_TEXT = /\bts=\d{1,20},\s?v1=[^\s"',;\\]{1,256}/gi;

/**
 * Credencial em `chave=valor` ou `chave: valor` (query, cookie, mensagem de erro), inclusive em JSON
 * dentro da linha do pino, onde as aspas chegam escapadas (`\\"token\\":\\"x\\"`). O valor para na
 * barra invertida para não quebrar o escape e deixar a linha com JSON inválido.
 */
const SECRET_PAIR_IN_TEXT =
  /\b(access_token|accessToken|token|password|senha|secret|api_key|apikey|admin_session|session)(\\?["']?\s{0,3}[:=]\s{0,3}\\?["']?)[^\s"'&,;\\]{1,2048}/gi;

/** Cabeçalho `Cookie` ou `Set-Cookie` copiado num texto: o valor inteiro sai. */
const COOKIE_HEADER_IN_TEXT = /\b(Set-Cookie|Cookie)(\s{0,3}:\s{0,3})[^\r\n"\\]{1,4096}/gi;

/** CPF com pontuação (`123.456.789-09`). */
const CPF_FORMATTED_IN_TEXT = /(?<![\w.-])\d{3}\.\d{3}\.\d{3}-\d{2}(?![\w.-])/g;

/** Onze dígitos soltos: só viram `[cpf]` se os dígitos verificadores baterem (ver `isCpf`). */
const ELEVEN_DIGITS_IN_TEXT = /(?<![\w.+-])\d{11}(?![\w-])/g;

/**
 * Confere os dois dígitos verificadores do CPF. Assim um id numérico de 11 dígitos só é apagado na
 * coincidência rara de também ser um CPF válido.
 */
export function isCpf(digits: string): boolean {
  if (!/^\d{11}$/.test(digits) || /^(\d)\1{10}$/.test(digits)) return false;
  const nums = [...digits].map(Number);
  const check = (len: number) => {
    const sum = nums.slice(0, len).reduce((acc, n, i) => acc + n * (len + 1 - i), 0);
    const rest = (sum * 10) % 11;
    return rest === 10 ? 0 : rest;
  };
  return check(9) === nums[9] && check(10) === nums[10];
}

/** Tokens com prefixo conhecido: Mercado Pago (`APP_USR-`, `TEST-`) e Resend (`re_`). */
const PREFIXED_TOKEN_IN_TEXT = /\b(?:APP_USR-|TEST-|re_)[A-Za-z0-9_-]{16,2048}/g;

/**
 * Telefone brasileiro com pontuação: `+55` e DDD opcionais, hífen, ponto ou espaço entre as metades
 * (`(11) 91234-5678`, `11 91234-5678`, `+55 11 91234.5678`, `1234-5678`). Não casa dentro de UUID
 * nem de palavra.
 */
const PHONE_IN_TEXT =
  /(?<![\w@.-])(?:\+55[\s.-]?)?(?:\(\d{2}\)\s?|\d{2}[\s.-]?)?9?\d{4}[\s.-]\d{4}(?![\w@-])/g;

/**
 * Telefone só com dígitos. Para não apagar ids numéricos (pedido, pagamento do MP), só casa com
 * `+55`, com DDD entre parênteses ou no formato de celular com DDD (`11912345678`).
 */
const PHONE_DIGITS_IN_TEXT =
  /(?<![\w@.+-])(?:\+55\s?(?:\(\d{2}\)\s?|\d{2})9?\d{8}|\(\d{2}\)\s?9?\d{8}|\d{2}9\d{8})(?![\w@-])/g;

/**
 * Tira de texto livre o que pode sair por `err.message` ou mensagem de log: credenciais
 * (cookie, Bearer, `token=`, assinatura do MP, tokens com prefixo), e-mails, CPFs e telefones.
 */
export function scrubText(text: string): string {
  return text
    .replace(COOKIE_HEADER_IN_TEXT, '$1$2[redacted]')
    .replace(AUTH_SCHEME_IN_TEXT, '$1 [redacted]')
    .replace(SIGNATURE_IN_TEXT, '[redacted]')
    .replace(SECRET_PAIR_IN_TEXT, '$1$2[redacted]')
    .replace(PREFIXED_TOKEN_IN_TEXT, '[redacted]')
    .replace(EMAIL_IN_TEXT, '[email]')
    .replace(CPF_FORMATTED_IN_TEXT, '[cpf]')
    .replace(ELEVEN_DIGITS_IN_TEXT, (digits) => (isCpf(digits) ? '[cpf]' : digits))
    .replace(PHONE_IN_TEXT, '[telefone]')
    .replace(PHONE_DIGITS_IN_TEXT, '[telefone]');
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
