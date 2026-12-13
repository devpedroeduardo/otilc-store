import { stateSchema, type BrazilianState } from '@otilc/shared';
import { z } from 'zod';

/** Endereço de um CEP. Campo vazio no ViaCEP (cidade com CEP único) vira `null`. */
export interface CepAddress {
  street: string | null;
  district: string | null;
  city: string | null;
  state: BrazilianState | null;
}

/** Consulta de endereço pelo CEP. Os testes injetam um provedor simulado em `CEP_PROVIDER`. */
export interface CepProvider {
  /** `null` quando o CEP não existe. Lança `CepLookupError` em falha do provedor. */
  lookup(cep: string): Promise<CepAddress | null>;
}

export const CEP_PROVIDER = Symbol('CEP_PROVIDER');

export class CepLookupError extends Error {
  override readonly name = 'CepLookupError';
}

const TIMEOUT_MS = 10_000;

const text = z
  .string()
  .max(200)
  .transform((value) => value.trim() || null)
  .nullish()
  .transform((value) => value ?? null);

const foundSchema = z.object({
  logradouro: text,
  bairro: text,
  localidade: text,
  // UF fora da lista vira null: o cliente escolhe no formulário.
  uf: z.unknown().transform((value) => {
    const parsed = stateSchema.safeParse(value);
    return parsed.success ? parsed.data : null;
  }),
});

/**
 * Lê `GET /ws/{cep}/json/` do ViaCEP. CEP de formato válido e inexistente vem com `erro` (a
 * documentação escreve "true"; aceita o booleano e o texto).
 */
export function parseViaCepResponse(body: unknown): CepAddress | null {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new CepLookupError('resposta inválida');
  }
  const erro = (body as { erro?: unknown }).erro;
  if (erro === true || erro === 'true') return null;
  const parsed = foundSchema.safeParse(body);
  if (!parsed.success) throw new CepLookupError('resposta inválida');
  const { logradouro, bairro, localidade, uf } = parsed.data;
  return { street: logradouro, district: bairro, city: localidade, state: uf };
}

/** Cliente do ViaCEP (sem token). A URL base vem de `VIACEP_API_URL`. */
export class ViaCepClient implements CepProvider {
  constructor(
    private readonly baseUrl: string,
    private readonly fetchFn: typeof fetch = fetch,
  ) {}

  async lookup(cep: string): Promise<CepAddress | null> {
    // Só 8 dígitos chegam aqui (cepSchema); a checagem evita montar URL com outro texto.
    if (!/^\d{8}$/.test(cep)) throw new CepLookupError('CEP inválido');
    let res: Response;
    try {
      res = await this.fetchFn(`${this.baseUrl}/ws/${cep}/json/`, {
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (err) {
      const timeout = err instanceof Error && err.name === 'TimeoutError';
      throw new CepLookupError(timeout ? 'tempo esgotado' : 'rede');
    }
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      throw new CepLookupError(`HTTP ${res.status}`);
    }
    let json: unknown;
    try {
      json = await res.json();
    } catch {
      throw new CepLookupError('resposta não é JSON');
    }
    return parseViaCepResponse(json);
  }
}
