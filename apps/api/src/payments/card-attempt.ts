/**
 * Identidade da cobrança no cartão antes e depois de o Mercado Pago responder (spec-045, decisões
 * 22 a 25). A cobrança é gravada antes da chamada; até a loja conhecer o id da order,
 * `payments.provider_payment_id` guarda um marcador. Só este arquivo monta e reconhece o marcador,
 * que nunca vai ao Mercado Pago como id: a order é buscada pela referência da cobrança.
 */
const MARKER_PREFIX = 'SEM-ORDER-';
const REFERENCE_PREFIX = 'card-';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Padrão do `LIKE` que acha as cobranças ainda sem order. */
export const ORDERLESS_PATTERN = `${MARKER_PREFIX}%`;

/**
 * Tempo, a partir da chamada, em que uma tentativa sem resposta segura o pedido mesmo que a busca
 * não ache a order. É escolha nossa: a documentação não diz em quanto tempo uma order nova aparece
 * na busca, e o teste manual no sandbox precisa confirmar que 2 minutos bastam.
 */
export const ORDERLESS_HOLD_SECONDS = 120;

/** Por quanto tempo a conciliação ainda busca a order de uma tentativa já liberada. */
export const RELEASED_WATCH_HOURS = 24;

/** `provider_payment_id` da cobrança cuja order a loja ainda não conhece. */
export function orderlessMarker(paymentId: string): string {
  return `${MARKER_PREFIX}${paymentId}`;
}

export function isOrderlessMarker(providerPaymentId: string): boolean {
  return providerPaymentId.startsWith(MARKER_PREFIX);
}

export function paymentIdFromMarker(providerPaymentId: string): string {
  return providerPaymentId.slice(MARKER_PREFIX.length);
}

/**
 * `external_reference` da order do cartão: única por cobrança, para a order achada apontar para uma
 * tentativa só. O Mercado Pago aceita até 64 caracteres, só letras, números, hífen e sublinhado;
 * aqui são 41. A do Pix continua sendo o id do pedido.
 */
export function cardReference(paymentId: string): string {
  return `${REFERENCE_PREFIX}${paymentId}`;
}

/** Id da cobrança que a referência aponta; `null` se ela não é de cartão. */
export function paymentIdFromReference(reference: string | null): string | null {
  if (!reference?.startsWith(REFERENCE_PREFIX)) return null;
  const id = reference.slice(REFERENCE_PREFIX.length);
  return UUID.test(id) ? id : null;
}

/** Chave de idempotência: uma por cobrança, porque cada tentativa traz outro token no corpo. */
export function cardIdempotencyKey(paymentId: string): string {
  return `otilc-card-${paymentId}`;
}
