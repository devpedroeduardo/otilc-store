import { z } from 'zod';

/** Um item do carrinho como a cotação precisa: medidas do produto embalado e preço do banco. */
export interface CarrierQuoteItem {
  id: string;
  weightGrams: number;
  lengthCm: number;
  widthCm: number;
  heightCm: number;
  unitPriceCents: number;
  quantity: number;
}

export interface CarrierQuoteRequest {
  fromCep: string;
  toCep: string;
  services: number[];
  items: CarrierQuoteItem[];
}

/** Serviço cotado sem erro para o CEP. O prazo ainda não tem os dias de preparo da loja. */
export interface CarrierQuote {
  serviceId: number;
  serviceName: string;
  carrierName: string;
  priceCents: number;
  deliveryDays: number;
}

/** Cotação de transportadoras. Os testes injetam um provedor simulado em `SHIPPING_PROVIDER`. */
export interface CarrierQuoteProvider {
  /** Lança `CarrierQuoteError` em qualquer falha do provedor. */
  quote(request: CarrierQuoteRequest): Promise<CarrierQuote[]>;
}

export const SHIPPING_PROVIDER = Symbol('SHIPPING_PROVIDER');

/**
 * Falha do provedor de frete: rede, tempo esgotado, status HTTP de erro ou resposta fora do
 * formato. A mensagem é só o motivo curto, para o log: nunca o token nem o corpo da resposta.
 */
export class CarrierQuoteError extends Error {
  override readonly name = 'CarrierQuoteError';
}

const CALCULATE_PATH = '/api/v2/me/shipment/calculate';
const TIMEOUT_MS = 10_000;

/** Preço em texto (`"37.79"`) para centavos, sem ponto flutuante. Zero não serve. */
const priceSchema = z
  .string()
  .regex(/^\d{1,7}(\.\d{1,2})?$/)
  .transform((value) => {
    const [reais, fraction = ''] = value.split('.');
    return Number(reais) * 100 + Number(fraction.padEnd(2, '0'));
  })
  .refine((cents) => cents > 0);

/** Serviço que o Melhor Envio marcou com erro para este CEP (ex.: "Serviço indisponível"). */
const serviceWithErrorSchema = z.object({
  id: z.number().int().positive(),
  error: z.unknown().refine((error) => error !== undefined && error !== null && error !== false),
});

const deliveryTimeSchema = z.number().int().min(0).max(365);

// custom_price e custom_delivery_time trazem os ajustes do painel do Melhor Envio e valem quando
// vêm. Se um deles vier fora do formato, o serviço é descartado e não volta ao valor sem ajuste.
const quotedServiceSchema = z.object({
  id: z.number().int().positive(),
  name: z.string().trim().min(1).max(80),
  price: priceSchema,
  custom_price: priceSchema.nullish(),
  delivery_time: deliveryTimeSchema,
  custom_delivery_time: deliveryTimeSchema.nullish(),
  company: z.object({ name: z.string().trim().min(1).max(80) }),
});

/**
 * Lê a resposta de `POST /api/v2/me/shipment/calculate` (docs.melhorenvio.com.br, "Cálculo de
 * fretes por produtos"): uma lista com um objeto por serviço. Preço e prazo saem de
 * `custom_price` e `custom_delivery_time` quando vêm, senão de `price` e `delivery_time`.
 * Serviço com `error` some; serviço
 * sem erro e fora do formato também, e a resposta só é inválida se nenhum serviço servir e algum
 * veio quebrado. Corpo que não é lista é inválido.
 */
export function parseCalculateResponse(body: unknown): CarrierQuote[] {
  if (!Array.isArray(body)) throw new CarrierQuoteError('resposta inválida');
  const quotes: CarrierQuote[] = [];
  let malformed = 0;
  for (const entry of body) {
    if (serviceWithErrorSchema.safeParse(entry).success) continue;
    const parsed = quotedServiceSchema.safeParse(entry);
    if (!parsed.success) {
      malformed += 1;
      continue;
    }
    quotes.push({
      serviceId: parsed.data.id,
      serviceName: parsed.data.name,
      carrierName: parsed.data.company.name,
      priceCents: parsed.data.custom_price ?? parsed.data.price,
      deliveryDays: parsed.data.custom_delivery_time ?? parsed.data.delivery_time,
    });
  }
  if (quotes.length === 0 && malformed > 0) throw new CarrierQuoteError('resposta inválida');
  return quotes;
}

/** Centavos para reais com duas casas, como o `insurance_value` espera (`12990` → `129.9`). */
function toReais(cents: number): number {
  return Number((cents / 100).toFixed(2));
}

/**
 * Cliente da cotação do Melhor Envio com `fetch` nativo. Timeout de 10 s e sem retry: a loja
 * mostra "tente de novo" e o cliente recota. A URL base vem de `MELHOR_ENVIO_API_URL`, obrigatória com o token (sandbox,
 * produção ou o stub local dos testes no navegador).
 */
export class MelhorEnvioClient implements CarrierQuoteProvider {
  constructor(
    private readonly config: { token: string; apiUrl: string; userAgent: string },
    private readonly fetchFn: typeof fetch = fetch,
  ) {}

  async quote(request: CarrierQuoteRequest): Promise<CarrierQuote[]> {
    const body = {
      from: { postal_code: request.fromCep },
      to: { postal_code: request.toCep },
      products: request.items.map((item) => ({
        id: item.id,
        width: item.widthCm,
        height: item.heightCm,
        length: item.lengthCm,
        weight: item.weightGrams / 1000,
        insurance_value: toReais(item.unitPriceCents),
        quantity: item.quantity,
      })),
      options: { receipt: false, own_hand: false },
      services: request.services.join(','),
    };
    let res: Response;
    try {
      res = await this.fetchFn(`${this.config.apiUrl}${CALCULATE_PATH}`, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this.config.token}`,
          'User-Agent': this.config.userAgent,
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (err) {
      const timeout = err instanceof Error && err.name === 'TimeoutError';
      throw new CarrierQuoteError(timeout ? 'tempo esgotado' : 'rede');
    }
    if (!res.ok) {
      // Só o status: o corpo de erro pode ecoar o que foi enviado.
      await res.body?.cancel().catch(() => undefined);
      throw new CarrierQuoteError(`HTTP ${res.status}`);
    }
    let json: unknown;
    try {
      json = await res.json();
    } catch {
      throw new CarrierQuoteError('resposta não é JSON');
    }
    return parseCalculateResponse(json);
  }
}
