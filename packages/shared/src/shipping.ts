import { z } from 'zod';
import { integer } from './zod-compat';

// ---------------------------------------------------------------------------
// Frete por CEP (spec-044). Contrato em docs/api/frete.md.
// ---------------------------------------------------------------------------

/** CEP com ou sem hífen ("62010-000" ou "62010000"). Sai sempre com 8 dígitos, sem hífen. */
export const cepSchema = z
  .string()
  .trim()
  .regex(/^\d{5}-?\d{3}$/, 'CEP inválido.')
  .transform((cep) => cep.replace('-', ''));

/** "62010000" → "62010-000". Só para exibição. */
export function formatCep(cep: string): string {
  return /^\d{8}$/.test(cep) ? `${cep.slice(0, 5)}-${cep.slice(5)}` : cep;
}

export const brazilianStates = [
  'AC',
  'AL',
  'AM',
  'AP',
  'BA',
  'CE',
  'DF',
  'ES',
  'GO',
  'MA',
  'MG',
  'MS',
  'MT',
  'PA',
  'PB',
  'PE',
  'PI',
  'PR',
  'RJ',
  'RN',
  'RO',
  'RR',
  'RS',
  'SC',
  'SE',
  'SP',
  'TO',
] as const;
export const stateSchema = z.enum(brazilianStates, 'UF inválida.');
export type BrazilianState = z.infer<typeof stateSchema>;

/** Endereço de entrega digitado no checkout. Vai copiado para o pedido. */
export const shippingAddressSchema = z.object({
  cep: cepSchema,
  street: z.string().trim().min(2).max(160),
  number: z.string().trim().min(1).max(20),
  complement: z.string().trim().max(80).nullable().optional(),
  district: z.string().trim().min(2).max(80),
  city: z.string().trim().min(2).max(80),
  state: stateSchema,
});
export type ShippingAddressInput = z.infer<typeof shippingAddressSchema>;

export interface ShippingAddressDto {
  cep: string;
  street: string;
  number: string;
  complement: string | null;
  district: string;
  city: string;
  state: BrazilianState;
}

/** Retirada no endereço da loja, entrega local (faixa de CEP) ou transportadora cotada. */
export const shippingMethodSchema = z.enum(['pickup', 'local', 'carrier']);
export type ShippingMethod = z.infer<typeof shippingMethodSchema>;

/**
 * Id de uma opção dentro da cotação: `pickup`, `local` ou `carrier:<id do serviço no provedor>`
 * (ex.: `carrier:1`). Qualquer outro formato é recusado com 400.
 */
export const shippingOptionIdSchema = z
  .string()
  .regex(/^(?:pickup|local|carrier:\d{1,6})$/, 'Opção de frete inválida.');

/** Corpo de `POST /api/shipping/quotes`. Os itens são os mesmos do checkout; o preço vem do banco. */
export const shippingQuoteRequestSchema = z.object({
  cep: cepSchema,
  items: z
    .array(
      z.object({
        variantId: z.string().min(1).max(64),
        quantity: z.number().check(integer).min(1).max(10),
      }),
    )
    .min(1, 'O carrinho está vazio.')
    .max(30),
});
export type ShippingQuoteRequest = z.infer<typeof shippingQuoteRequestSchema>;

export interface ShippingOptionDto {
  /** Id a mandar no checkout (`shipping.optionId`). */
  id: string;
  method: ShippingMethod;
  /** Nome do serviço: "PAC", "SEDEX", ".Package", "Retirada", "Entrega local". */
  serviceName: string;
  /** Transportadora ("Correios", "Jadlog"); `null` nas opções locais. */
  carrierName: string | null;
  priceCents: number;
  /** Prazo em dias úteis, já somados os dias de preparo da loja. Exibir como "até N dias úteis". */
  deliveryDays: number;
  /** Só na retirada: onde buscar o pedido. */
  pickupAddress: string | null;
}

export interface ShippingQuoteDto {
  quoteId: string;
  cep: string;
  /** A cotação vale até aqui (30 min). Depois, o checkout recebe 409 e a tela recota. */
  expiresAt: string;
  /** Ordenadas por preço (menor primeiro). Pode vir vazia. */
  options: ShippingOptionDto[];
  /**
   * `true` quando o provedor de frete falhou (timeout, erro, resposta inválida): só as opções
   * locais vieram, e a tela oferece tentar de novo. Sem provedor configurado é `false`.
   */
  carrierQuoteFailed: boolean;
}

/** Escolha do frete no checkout: só a referência à cotação gravada na API, nunca um preço. */
export const checkoutShippingSchema = z
  .object({
    quoteId: z.uuid('Cotação de frete inválida.'),
    optionId: shippingOptionIdSchema,
    /** Obrigatório fora da retirada; na retirada é ignorado. */
    address: shippingAddressSchema.nullable().optional(),
  })
  .superRefine((shipping, ctx) => {
    if (shipping.optionId !== 'pickup' && !shipping.address) {
      ctx.addIssue({
        code: 'custom',
        path: ['address'],
        message: 'Informe o endereço de entrega.',
      });
    }
  })
  .transform((shipping) => ({
    ...shipping,
    address: shipping.optionId === 'pickup' ? null : (shipping.address ?? null),
  }));
export type CheckoutShippingInput = z.infer<typeof checkoutShippingSchema>;

/**
 * Frete copiado para o pedido, como a loja mostra (`GET /api/orders/:id`). Não traz o endereço de
 * entrega: essa rota é pública para quem tem o id, e o endereço só aparece no painel.
 */
export interface OrderShippingDto {
  method: ShippingMethod;
  serviceName: string;
  carrierName: string | null;
  deliveryDays: number;
  /** Endereço de retirada; só quando `method` é `pickup`. */
  pickupAddress: string | null;
}

/** Frete do pedido no painel: inclui o endereço de entrega (`null` na retirada). */
export interface AdminOrderShippingDto extends OrderShippingDto {
  address: ShippingAddressDto | null;
}

/** Erros do checkout ligados à cotação (`409`). A tela recota e pede a escolha de novo. */
export const shippingErrorCodeSchema = z.enum([
  'SHIPPING_QUOTE_EXPIRED',
  'SHIPPING_QUOTE_MISMATCH',
  'SHIPPING_OPTION_UNAVAILABLE',
]);
export type ShippingErrorCode = z.infer<typeof shippingErrorCodeSchema>;

export const shippingErrorMessages: Record<ShippingErrorCode, string> = {
  SHIPPING_QUOTE_EXPIRED: 'A cotação do frete venceu. Calcule o frete de novo.',
  SHIPPING_QUOTE_MISMATCH:
    'O carrinho ou o CEP mudou depois da cotação do frete. Calcule o frete de novo.',
  SHIPPING_OPTION_UNAVAILABLE:
    'A opção de frete escolhida não está disponível. Calcule o frete de novo.',
};

/** Corpo do `409` de frete em `POST /api/orders`. */
export const shippingErrorResponseSchema = z.object({
  statusCode: z.literal(409),
  code: shippingErrorCodeSchema,
  message: z.string(),
});
export type ShippingErrorResponse = z.infer<typeof shippingErrorResponseSchema>;

/** Resposta de `GET /api/shipping/cep/:cep`. `found: false` deixa o cliente digitar tudo. */
export interface CepLookupDto {
  cep: string;
  found: boolean;
  street: string | null;
  district: string | null;
  city: string | null;
  state: BrazilianState | null;
}

/** "até 1 dia útil" / "até 7 dias úteis". */
export function formatDeliveryDays(days: number): string {
  return days === 1 ? 'até 1 dia útil' : `até ${days} dias úteis`;
}

// ---------------------------------------------------------------------------
// Peso e medidas do produto (já embalado)
// ---------------------------------------------------------------------------

export const weightGramsSchema = z.number().check(integer).positive().max(30_000);
export const dimensionCmSchema = z.number().check(integer).positive().max(200);
