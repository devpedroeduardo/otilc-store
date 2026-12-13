import type { CepLookupDto, ShippingQuoteDto, ShippingQuoteRequest } from '@otilc/shared';

const PUBLIC_API_URL = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:3333';

export type QuoteResult =
  | { kind: 'quote'; quote: ShippingQuoteDto }
  | { kind: 'error'; code: 'INVALID' | 'UNAVAILABLE_ITEM' | 'RATE_LIMITED' | 'FAILED' };

function isQuote(body: unknown): body is ShippingQuoteDto {
  const quote = body as Partial<ShippingQuoteDto> | null;
  return (
    !!quote &&
    typeof quote.quoteId === 'string' &&
    typeof quote.cep === 'string' &&
    Array.isArray(quote.options) &&
    typeof quote.carrierQuoteFailed === 'boolean'
  );
}

/** Pede a cotação à API. O preço do frete só vem de volta daqui, nunca do navegador. */
export async function requestShippingQuote(input: ShippingQuoteRequest): Promise<QuoteResult> {
  try {
    const res = await fetch(`${PUBLIC_API_URL}/api/shipping/quotes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
      cache: 'no-store',
    });
    const body: unknown = await res.json().catch(() => null);
    if (res.status === 201 && isQuote(body)) return { kind: 'quote', quote: body };
    if (res.status === 400) return { kind: 'error', code: 'INVALID' };
    if (res.status === 422) return { kind: 'error', code: 'UNAVAILABLE_ITEM' };
    if (res.status === 429) return { kind: 'error', code: 'RATE_LIMITED' };
    return { kind: 'error', code: 'FAILED' };
  } catch {
    return { kind: 'error', code: 'FAILED' };
  }
}

/** Endereço pelo CEP. Qualquer falha vira `null`: o cliente digita o endereço à mão. */
export async function lookupCep(cep: string): Promise<CepLookupDto | null> {
  try {
    const res = await fetch(`${PUBLIC_API_URL}/api/shipping/cep/${encodeURIComponent(cep)}`, {
      cache: 'no-store',
    });
    if (res.status !== 200) return null;
    const body = (await res.json().catch(() => null)) as CepLookupDto | null;
    return body && typeof body.found === 'boolean' ? body : null;
  } catch {
    return null;
  }
}
