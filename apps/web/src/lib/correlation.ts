/** Id de correlação entre a loja e a API (spec-041, contrato com a spec-040). */
export const REQUEST_ID_HEADER = 'x-request-id';

// Mesma regex da API: só passa id curto e sem quebra de linha.
const REQUEST_ID_PATTERN = /^[A-Za-z0-9._-]{1,128}$/;

/** O id, se passar na regex; senão undefined. */
export function validRequestId(value: string | null | undefined): string | undefined {
  return value && REQUEST_ID_PATTERN.test(value) ? value : undefined;
}

/** Usa o id recebido se ele for válido; senão gera um UUID novo. */
export function resolveRequestId(incoming: string | null | undefined): string {
  return validRequestId(incoming) ?? crypto.randomUUID();
}

// ---------------------------------------------------------------------------
// Id da requisição em curso, para as chamadas à API feitas no servidor.
//
// `api.ts` e `admin-api.ts` também entram no JS do navegador, e o `next/headers` só pode existir
// no grafo do servidor: nem um `import()` atrás de `typeof window` escapa da checagem do build.
// Por isso quem lê o cabeçalho (`request-id.ts`, só do servidor) se registra aqui na subida do
// servidor (`instrumentation.ts`), e as chamadas só consultam o registro. O registro fica em
// `globalThis` porque o `instrumentation` e as páginas saem em bundles diferentes. O nome da chave
// não cita a marca: este arquivo vai no JS do navegador, e a loja Demo não pode ter a OTILC lá.
// ---------------------------------------------------------------------------

type RequestIdProvider = () => Promise<string | undefined>;
const PROVIDER_KEY = Symbol.for('store.requestIdProvider');
const registry = globalThis as unknown as Record<symbol, RequestIdProvider | undefined>;

export function setRequestIdProvider(provider: RequestIdProvider): void {
  registry[PROVIDER_KEY] = provider;
}

/** Id da requisição em curso. No navegador, ou sem requisição, devolve undefined. */
export async function currentRequestId(): Promise<string | undefined> {
  if (typeof window !== 'undefined') return undefined;
  return registry[PROVIDER_KEY]?.();
}
