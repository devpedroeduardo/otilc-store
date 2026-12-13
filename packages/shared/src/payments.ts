import { z } from 'zod';
import { integer } from './zod-compat';
import { orderStatusSchema } from './admin';

// ---------------------------------------------------------------------------
// Cobrança Pix (spec-014). Contrato dos endpoints em `docs/api/pagamentos.md`.
// ---------------------------------------------------------------------------

/** Status da cobrança Pix como a loja vê, independente do provedor. */
export const pixChargeStatusSchema = z.enum([
  'PENDING',
  'APPROVED',
  'REJECTED',
  'CANCELLED',
  'REFUNDED',
]);
export type PixChargeStatus = z.infer<typeof pixChargeStatusSchema>;

/** Cobrança Pix devolvida por `POST` e `GET /api/orders/:id/pix`. */
export const pixChargeSchema = z.object({
  orderId: z.uuid(),
  /** Status do pedido no mesmo instante: a página para de consultar quando ele sai de PENDING_PAYMENT. */
  orderStatus: orderStatusSchema,
  status: pixChargeStatusSchema,
  /** Sempre o total do pedido calculado no servidor. */
  amountCents: z.number().check(integer).positive(),
  /** Código "copia e cola". */
  qrCode: z.string().min(1),
  /** Imagem PNG do QR code em base64, sem o prefixo `data:`. */
  qrCodeBase64: z.base64().min(1),
  /** Prazo para pagar: o vencimento da reserva do pedido. */
  expiresAt: z.iso.datetime({ offset: true }),
});
export type PixChargeDto = z.infer<typeof pixChargeSchema>;

// ---------------------------------------------------------------------------
// Erros
// ---------------------------------------------------------------------------

export const pixErrorCodeSchema = z.enum([
  'PIX_UNAVAILABLE',
  'ORDER_NOT_PAYABLE',
  'PAYMENT_IN_PROGRESS',
]);
export type PixErrorCode = z.infer<typeof pixErrorCodeSchema>;

/** Status HTTP de cada código de erro do Pix. */
export const pixErrorStatus = {
  PIX_UNAVAILABLE: 503,
  ORDER_NOT_PAYABLE: 409,
  PAYMENT_IN_PROGRESS: 409,
} as const satisfies Record<PixErrorCode, number>;

const orderNotPayableMessage =
  'Este pedido não pode mais ser pago: ele já foi pago, foi cancelado ou o prazo para pagamento acabou.';
const paymentInProgressMessage =
  'Já existe um pagamento em análise para este pedido. Aguarde a resposta antes de tentar de novo.';

/** Mensagens exibidas ao cliente. */
export const pixErrorMessages: Record<PixErrorCode, string> = {
  PIX_UNAVAILABLE: 'O pagamento por Pix está indisponível no momento. Tente de novo em instantes.',
  ORDER_NOT_PAYABLE: orderNotPayableMessage,
  PAYMENT_IN_PROGRESS: paymentInProgressMessage,
};

/** Corpo de erro de `POST /api/orders/:id/pix` com código (`409` e `503`). */
export const pixErrorResponseSchema = z.object({
  statusCode: z.number().check(integer),
  code: pixErrorCodeSchema,
  message: z.string(),
});
export type PixErrorResponse = z.infer<typeof pixErrorResponseSchema>;

// ---------------------------------------------------------------------------
// Cartão de crédito (spec-045). Contrato em `docs/api/pagamentos.md`.
// ---------------------------------------------------------------------------

/** Meio de pagamento de uma cobrança. Cobranças anteriores à spec-045 são `pix`. */
export const paymentMethodSchema = z.enum(['pix', 'credit_card']);
export type PaymentMethod = z.infer<typeof paymentMethodSchema>;

/** Status de qualquer cobrança, Pix ou cartão: os mesmos 5 valores. */
export const paymentChargeStatusSchema = pixChargeStatusSchema;
export type PaymentChargeStatus = PixChargeStatus;

/** Tentativas de cartão por pedido; a sexta responde `409 CARD_ATTEMPTS_EXCEEDED`. */
export const CARD_MAX_ATTEMPTS = 5;

/** Teto absoluto de parcelas. O teto da loja (`MP_MAX_INSTALLMENTS`) fica entre 1 e este. */
export const CARD_INSTALLMENTS_LIMIT = 12;

/**
 * Motivo da recusa do cartão, já traduzido do `status_detail` do Mercado Pago. O código cru do
 * Mercado Pago nunca sai na resposta. A loja escolhe o texto em português pelo código (spec-046).
 */
export const cardDeclineCodeSchema = z.enum([
  'INSUFFICIENT_FUNDS',
  'INVALID_DATA',
  'REJECTED_BY_BANK',
  'CALL_FOR_AUTHORIZE',
  'INVALID_INSTALLMENTS',
  'TRY_AGAIN',
  'TRY_OTHER_CARD',
]);
export type CardDeclineCode = z.infer<typeof cardDeclineCodeSchema>;

const installmentsSchema = z.number().check(integer).min(1).max(CARD_INSTALLMENTS_LIMIT);

/** Documento do pagador como o Brick devolve: só dígitos. Repassado ao Mercado Pago, nunca gravado. */
const payerIdentificationSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('CPF'), number: z.string().regex(/^\d{11}$/, 'CPF inválido.') }),
  z.strictObject({
    type: z.literal('CNPJ'),
    number: z.string().regex(/^\d{14}$/, 'CNPJ inválido.'),
  }),
]);

/**
 * Corpo de `POST /api/orders/:id/card`, montado pela loja com o que o Card Payment Brick devolve.
 * Campos desconhecidos são recusados com `400`: o valor, o e-mail e o status nunca vêm do
 * navegador (a API cobra `orders.total_cents` e usa o e-mail do pedido). O número, a validade, o
 * CVV e o nome do titular nem chegam à API: o Brick os troca pelo `token`.
 */
export const cardPaymentRequestSchema = z.strictObject({
  /** Token de uso único gerado pelo Brick (`formData.token`). Nunca gravado nem logado. */
  token: z.string().regex(/^[A-Za-z0-9]{16,64}$/, 'Token do cartão inválido.'),
  /** Bandeira (`formData.payment_method_id`, ex.: `master`, `visa`, `elo`). */
  paymentMethodId: z.string().regex(/^[a-z][a-z0-9_]{1,29}$/, 'Bandeira inválida.'),
  /** Tipo do cartão (`additionalData.paymentTypeId`): só crédito nesta versão. */
  paymentTypeId: z.literal('credit_card'),
  /** Parcelas escolhidas no Brick. Acima de `maxInstallments` → `400 INSTALLMENTS_NOT_ALLOWED`. */
  installments: installmentsSchema,
  payer: z.strictObject({ identification: payerIdentificationSchema }),
  /** Últimos 4 dígitos (`additionalData.lastFourDigits`), só para exibir no painel e na página. */
  lastFourDigits: z
    .string()
    .regex(/^\d{4}$/, 'Últimos dígitos inválidos.')
    .optional(),
  /**
   * Device ID antifraude (`window.MP_DEVICE_SESSION_ID`, criado pelo SDK JS do Mercado Pago).
   * Repassado no header `X-meli-session-id`, nunca gravado.
   */
  deviceId: z
    .string()
    .regex(/^[A-Za-z0-9_:.-]{1,128}$/, 'Device ID inválido.')
    .optional(),
});
export type CardPaymentRequest = z.infer<typeof cardPaymentRequestSchema>;

/**
 * URL do desafio 3DS que o Mercado Pago devolve em `transaction_security.url`. Só sai na resposta
 * do `POST /card` (não é gravada) e só quando a cobrança fica `PENDING` esperando o desafio.
 */
const challengeUrlSchema = z.url({
  protocol: /^https$/,
  hostname: /^([a-z0-9-]+\.)*mercadopago\.com(\.[a-z]{2})?$/,
});

/** Cobrança no cartão devolvida por `POST /api/orders/:id/card` e `GET /api/orders/:id/payment`. */
export const cardChargeSchema = z.object({
  method: z.literal('credit_card'),
  orderId: z.uuid(),
  orderStatus: orderStatusSchema,
  status: paymentChargeStatusSchema,
  /** Sempre o total do pedido calculado no servidor (os juros do parcelamento ficam com o MP). */
  amountCents: z.number().check(integer).positive(),
  installments: installmentsSchema,
  cardBrand: z.string().min(1).max(30),
  cardLastFour: z
    .string()
    .regex(/^\d{4}$/)
    .nullable(),
  /** Preenchido só com `status = REJECTED`. */
  declineCode: cardDeclineCodeSchema.nullable(),
  /** Desafio 3DS pendente; `null` fora do `POST` ou sem desafio. */
  challengeUrl: challengeUrlSchema.nullable(),
  /** Prazo para pagar: o vencimento da reserva do pedido. */
  expiresAt: z.iso.datetime({ offset: true }),
});
export type CardChargeDto = z.infer<typeof cardChargeSchema>;

/** Cobrança mais recente do pedido, de qualquer meio (`GET /api/orders/:id/payment`). */
export const paymentChargeSchema = z.discriminatedUnion('method', [
  pixChargeSchema.extend({ method: z.literal('pix') }),
  cardChargeSchema,
]);
export type PaymentChargeDto = z.infer<typeof paymentChargeSchema>;

/** Meios disponíveis para o pedido (`GET /api/orders/:id/payment-options`), para montar a página. */
export const paymentOptionsSchema = z.object({
  orderId: z.uuid(),
  orderStatus: orderStatusSchema,
  /** Valor que o Brick mostra (`initialization.amount`), em centavos: o total do pedido. */
  amountCents: z.number().check(integer).positive(),
  expiresAt: z.iso.datetime({ offset: true }),
  pix: z.object({ enabled: z.boolean() }),
  card: z.object({
    /** `false` sem as credenciais do Mercado Pago, como o Pix. */
    enabled: z.boolean(),
    maxInstallments: installmentsSchema,
    /** Tentativas de cartão que ainda cabem no pedido, de 0 a `CARD_MAX_ATTEMPTS`. */
    attemptsLeft: z.number().check(integer).min(0).max(CARD_MAX_ATTEMPTS),
  }),
});
export type PaymentOptionsDto = z.infer<typeof paymentOptionsSchema>;

export const cardErrorCodeSchema = z.enum([
  'CARD_UNAVAILABLE',
  'ORDER_NOT_PAYABLE',
  'PAYMENT_IN_PROGRESS',
  'CARD_ATTEMPTS_EXCEEDED',
  'INSTALLMENTS_NOT_ALLOWED',
]);
export type CardErrorCode = z.infer<typeof cardErrorCodeSchema>;

/** Status HTTP de cada código de erro do cartão. */
export const cardErrorStatus = {
  CARD_UNAVAILABLE: 503,
  ORDER_NOT_PAYABLE: 409,
  PAYMENT_IN_PROGRESS: 409,
  CARD_ATTEMPTS_EXCEEDED: 409,
  INSTALLMENTS_NOT_ALLOWED: 400,
} as const satisfies Record<CardErrorCode, number>;

/** Mensagens exibidas ao cliente. */
export const cardErrorMessages: Record<CardErrorCode, string> = {
  CARD_UNAVAILABLE:
    'O pagamento com cartão está indisponível no momento. Tente de novo em instantes ou pague com Pix.',
  ORDER_NOT_PAYABLE: orderNotPayableMessage,
  PAYMENT_IN_PROGRESS: paymentInProgressMessage,
  CARD_ATTEMPTS_EXCEEDED:
    'Este pedido chegou ao limite de tentativas com cartão. Você ainda pode pagar com Pix.',
  INSTALLMENTS_NOT_ALLOWED: 'Esse número de parcelas não está disponível.',
};

/** Corpo de erro de `POST /api/orders/:id/card` com código. */
export const cardErrorResponseSchema = z.object({
  statusCode: z.number().check(integer),
  code: cardErrorCodeSchema,
  message: z.string(),
});
export type CardErrorResponse = z.infer<typeof cardErrorResponseSchema>;

/** Cobrança no detalhe do pedido do painel (`AdminOrderDetailDto.payments`), da mais nova à mais antiga. */
export interface AdminOrderPaymentDto {
  method: PaymentMethod;
  status: PaymentChargeStatus;
  amountCents: number;
  /** Só cartão; `null` no Pix. */
  installments: number | null;
  cardBrand: string | null;
  cardLastFour: string | null;
  declineCode: CardDeclineCode | null;
  createdAt: string;
}

// ---------------------------------------------------------------------------
// Webhook do Mercado Pago (`POST /api/webhooks/mercadopago`)
// ---------------------------------------------------------------------------

/**
 * Id de uma order do Mercado Pago (API de Orders, spec-021): `ORD` seguido de letras maiúsculas e
 * dígitos (ex.: `ORD01JP84C939T20S0P1DN382FQ6K`). É o id guardado em `payments.provider_payment_id`
 * e o único aceito nas chamadas ao Mercado Pago e nas notificações `type=order`.
 */
export const mercadoPagoOrderIdSchema = z
  .string()
  .regex(/^ORD[0-9A-Z]{26,40}$/, 'Id de order inválido.');

/**
 * Id do recurso notificado, de qualquer tipo. Só depois de saber que a notificação é `type=order`
 * o id passa por `mercadoPagoOrderIdSchema`: outros tipos (ex.: `payment`, de id numérico) são
 * ignorados com `200`, sem erro.
 */
const notificationResourceId = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z0-9]+$/, 'Id inválido.');

/**
 * Query da notificação. `data.id` é o id que entra no texto assinado do `x-signature`,
 * por isso é a fonte do id processado. Campos desconhecidos são descartados.
 */
export const mercadoPagoWebhookQuerySchema = z.object({
  'data.id': notificationResourceId,
  type: z.string().trim().min(1).max(64).optional(),
});
export type MercadoPagoWebhookQuery = z.infer<typeof mercadoPagoWebhookQuerySchema>;

/**
 * Corpo da notificação. Só `type` e `data.id` são lidos; o resto (inclusive qualquer status)
 * é descartado. O status vem sempre da consulta à order na API do Mercado Pago.
 */
export const mercadoPagoWebhookBodySchema = z.object({
  type: z.string().trim().min(1).max(64),
  action: z.string().trim().max(64).optional(),
  data: z.object({
    id: z
      .union([z.string(), z.number().check(integer).nonnegative()])
      .transform(String)
      .pipe(notificationResourceId),
  }),
});
export type MercadoPagoWebhookBody = z.infer<typeof mercadoPagoWebhookBodySchema>;
