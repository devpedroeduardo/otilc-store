import { Logger } from '@nestjs/common';
import { z } from 'zod';
import {
  cardChargeSchema,
  mercadoPagoOrderIdSchema,
  type PixChargeStatus,
  type CardPaymentRequest,
} from '@otilc/shared';

/**
 * Order do Mercado Pago (API de Orders, spec-021) como a loja precisa dela, já validada. Nunca
 * inclui dados do pagador.
 */
export interface ProviderPayment {
  /** Id da order (`ORD…`), o mesmo de `payments.provider_payment_id`. */
  id: string;
  /** Status da order (`action_required`, `processed`...). Ver `toChargeStatus`. */
  status: string;
  /** Detalhe do status da order (`waiting_transfer`, `accredited`...), quando vier. */
  statusDetail: string | null;
  externalReference: string | null;
  /** `total_amount` em centavos. */
  amountCents: number;
  /** `total_paid_amount` em centavos, quando vier. */
  paidAmountCents: number | null;
  /** Moeda da order (`BRL`), ou `null` se ela não disser. */
  currency: string | null;
  /**
   * `last_updated_date` da order. A referência do `GET /v1/orders/{id}` não traz data de
   * aprovação: na primeira vez que a order aparece aprovada, esta é a data usada (spec-021).
   */
  dateLastUpdated: Date | null;
}

export interface CreatedPixPayment extends ProviderPayment {
  qrCode: string;
  qrCodeBase64: string;
}

export interface CreatePixInput {
  orderId: string;
  orderNumber: number;
  amountCents: number;
  payerEmail: string;
  /** Primeiro nome do cliente (no sandbox, `APRO` aprova o Pix sozinho). */
  payerFirstName: string;
  /** Validade do Pix como duração ISO 8601 (ex.: `PT31M`). */
  expirationTime: string;
  idempotencyKey: string;
}

export interface CreateCardInput {
  /** `external_reference` da order, única por cobrança (`cardReference`). */
  reference: string;
  orderNumber: number;
  amountCents: number;
  /** E-mail do pedido, nunca o do navegador. */
  payerEmail: string;
  token: string;
  /** Bandeira (`payment_method.id`). */
  paymentMethodId: string;
  installments: number;
  /** Documento do pagador, repassado e nunca gravado nem logado. */
  identification: CardPaymentRequest['payer']['identification'];
  /** Device ID antifraude, vai no header `X-meli-session-id`. */
  deviceId: string | null;
  idempotencyKey: string;
}

export interface CreatedCardPayment extends ProviderPayment {
  /** Bandeira que o Mercado Pago cobrou. */
  cardBrand: string;
  /** Últimos 4 dígitos, quando a resposta os traz (`card.last_digits`). */
  cardLastFour: string | null;
  /** URL do desafio 3DS, só com `action_required/pending_challenge` e URL https do Mercado Pago. */
  challengeUrl: string | null;
}

/**
 * As chamadas do Mercado Pago que a loja usa, sobre a order do Pix e a do cartão (spec-045). Os
 * nomes vêm da API de Pagamentos (spec-014) e ficaram para não espalhar a troca de provedor pelo
 * resto do código. Os testes injetam um cliente simulado.
 */
export interface PixProvider {
  createPixPayment(input: CreatePixInput): Promise<CreatedPixPayment>;
  /**
   * Cria a order do cartão. Com `402` (order criada e transação recusada), devolve a order do
   * corpo, como numa resposta de sucesso: a recusa é um resultado, não uma falha do provedor.
   */
  createCardPayment(input: CreateCardInput): Promise<CreatedCardPayment>;
  getPayment(id: string): Promise<ProviderPayment>;
  /**
   * Id da order de cartão com esta `external_reference`, criada de `since` para cá; `null` só
   * quando o Mercado Pago responde que não há nenhuma. Resposta ambígua é `PixProviderError`.
   */
  findOrderId(reference: string, since: Date): Promise<string | null>;
  /**
   * Cancela a order do Pix ainda não pago e devolve como ela ficou no Mercado Pago. Se ela não
   * pode mais ser cancelada (já cancelada ou já paga), lança `PixProviderError` com
   * `notCancellable`: quem chama consulta a order para saber o estado real.
   */
  cancelPayment(id: string): Promise<ProviderPayment>;
}

export const PIX_PROVIDER = Symbol('PIX_PROVIDER');

/**
 * Falha do provedor: rede, tempo esgotado, status HTTP de erro ou resposta fora do schema.
 * A mensagem nunca traz o corpo da resposta (pode ter e-mail do pagador ou QR code).
 */
export class PixProviderError extends Error {
  override readonly name = 'PixProviderError';
  /** O cancelamento foi recusado porque a order não está mais cancelável (4xx do Mercado Pago). */
  readonly notCancellable: boolean;
  /**
   * O Mercado Pago recusou a criação antes de criar a order. Sem esta marca, a falha é incerta: a
   * order pode existir, e o cartão pode ter sido cobrado.
   */
  readonly noOrder: boolean;
  /** A order consultada não existe (404). */
  readonly notFound: boolean;

  constructor(
    message: string,
    options: { notCancellable?: boolean; noOrder?: boolean; notFound?: boolean } = {},
  ) {
    super(message);
    this.notCancellable = options.notCancellable ?? false;
    this.noOrder = options.noOrder ?? false;
    this.notFound = options.notFound ?? false;
  }
}

/** Status HTTP de erro do Mercado Pago, guardado para o cancelamento decidir. */
class MercadoPagoHttpError extends PixProviderError {
  constructor(
    readonly httpStatus: number,
    code: string | null,
  ) {
    super(`Mercado Pago respondeu ${httpStatus}${code ? ` (${code})` : ''}.`, {
      notFound: httpStatus === 404,
    });
  }
}

const MP_API = 'https://api.mercadopago.com';
const TIMEOUT_MS = 10_000;

/** Id de order válido: a checagem vem antes de qualquer chamada ao Mercado Pago. */
export function isOrderId(id: string): boolean {
  return mercadoPagoOrderIdSchema.safeParse(id).success;
}

/**
 * Mapeia o status da order (e o detalhe) para o status da cobrança. Sem classificação → `null`: o
 * status da cobrança não muda (a transição decide o que fazer). `charged_back` também é `null`:
 * numa cobrança aprovada ele só gera alerta (`isReversal`), e numa pendente não paga o pedido.
 * `failed` é terminal e sem dinheiro, então qualquer detalhe encerra a cobrança (spec-028);
 * `processed` com outro detalhe continua `null`, porque ali pode haver dinheiro recebido.
 */
export function toChargeStatus(
  status: string,
  statusDetail: string | null,
): PixChargeStatus | null {
  switch (status) {
    case 'created':
    case 'action_required':
    case 'processing':
    case 'in_review':
      return 'PENDING';
    case 'processed':
      return statusDetail === 'accredited' || statusDetail === 'partially_refunded'
        ? 'APPROVED'
        : null;
    case 'refunded':
      return 'REFUNDED';
    case 'canceled':
      return 'CANCELLED';
    case 'failed':
      return statusDetail === 'expired' ? 'CANCELLED' : 'REJECTED';
    default:
      return null;
  }
}

/** Status que desfazem, no todo ou em parte, um pagamento aprovado (estorno ou contestação). */
export function isReversal(status: string, statusDetail: string | null): boolean {
  return (
    status === 'refunded' ||
    status === 'charged_back' ||
    (status === 'processed' && statusDetail === 'partially_refunded')
  );
}

/** Valor em texto (`"50.00"`) para centavos, sem passar por número de ponto flutuante. */
const amountSchema = z
  .string()
  .regex(/^\d{1,9}(\.\d{1,2})?$/)
  .transform((value) => {
    const [reais, fraction = ''] = value.split('.');
    return Number(reais) * 100 + Number(fraction.padEnd(2, '0'));
  });

const orderSchema = z.object({
  id: mercadoPagoOrderIdSchema,
  status: z.string().min(1).max(40),
  status_detail: z.string().max(60).nullish(),
  external_reference: z.string().max(256).nullish(),
  total_amount: amountSchema,
  total_paid_amount: amountSchema.nullish(),
  // A doc mostra a moeda como `currency_id` ou `currency`; sem nenhuma, vale o país.
  currency_id: z.string().max(10).nullish(),
  currency: z.string().max(10).nullish(),
  country_code: z.string().max(10).nullish(),
  last_updated_date: z.iso.datetime({ offset: true }).nullish(),
});

/** A order criada precisa ter exatamente uma transação, Pix, com o QR code. */
const createdOrderSchema = orderSchema.extend({
  transactions: z.object({
    payments: z
      .array(
        z.object({
          payment_method: z.object({
            id: z.literal('pix'),
            qr_code: z.string().min(1).max(2000),
            qr_code_base64: z.base64().min(1).max(200_000),
          }),
        }),
      )
      .length(1),
  }),
});

/**
 * A order do cartão criada: uma transação só, de cartão de crédito. A resposta ecoa o token em
 * `payment_method.token`; ele não é lido, e o corpo nunca vai para o log.
 */
const createdCardOrderSchema = orderSchema.extend({
  transactions: z.object({
    payments: z
      .array(
        z.object({
          payment_method: z.object({
            id: z.string().regex(/^[a-z][a-z0-9_]{1,29}$/),
            type: z.literal('credit_card'),
            transaction_security: z.object({ url: z.string().max(2000).nullish() }).nullish(),
          }),
          card: z.object({ last_digits: z.string().max(20).nullish() }).nullish(),
        }),
      )
      .length(1),
  }),
});

/** Corpo do `402`: a doc manda olhar `errors`; a order vem em `data` ou na raiz. */
const failedOrderBodySchema = z.object({ data: z.unknown().optional() });

function toProviderPayment(o: z.infer<typeof orderSchema>): ProviderPayment {
  const currency = o.currency_id ?? o.currency ?? (o.country_code === 'BRA' ? 'BRL' : null);
  return {
    id: o.id,
    status: o.status,
    statusDetail: o.status_detail ?? null,
    externalReference: o.external_reference ?? null,
    amountCents: o.total_amount,
    paidAmountCents: o.total_paid_amount ?? null,
    currency,
    dateLastUpdated: o.last_updated_date ? new Date(o.last_updated_date) : null,
  };
}

/** Corpo de erro do Mercado Pago: só código e mensagem são lidos, para o log de diagnóstico. */
const errorBodySchema = z.object({
  errors: z
    .array(z.object({ code: z.unknown().optional(), message: z.unknown().optional() }))
    .min(1)
    .optional()
    .catch(undefined),
  error: z.unknown().optional(),
  code: z.unknown().optional(),
  message: z.unknown().optional(),
});

const MAX_ERROR_MESSAGE = 120;

/**
 * Código e mensagem do erro, prontos para o log. O código só passa se for um identificador e não
 * contiver o access token nem um texto de `redact`. A mensagem fica numa linha, truncada, sem
 * e-mail, sem o access token e sem os textos de `redact` (dados do pagador e token do cartão).
 */
function errorDetail(
  body: unknown,
  redact: string[],
  accessToken: string,
): { code: string | null; message: string } {
  const parsed = errorBodySchema.safeParse(body);
  if (!parsed.success) return { code: null, message: '' };
  const first = parsed.data.errors?.[0];
  const rawCode = first?.code ?? parsed.data.code ?? parsed.data.error;
  const hidden = [accessToken, ...redact].filter((text) => text.length >= 2);
  const code =
    typeof rawCode === 'string' &&
    /^[A-Za-z0-9_.-]{1,64}$/.test(rawCode) &&
    !hidden.some((text) => rawCode.includes(text))
      ? rawCode
      : null;
  const rawMessage = first?.message ?? parsed.data.message;
  if (typeof rawMessage !== 'string') return { code, message: '' };
  let message = rawMessage;
  if (accessToken.length >= 2) message = message.split(accessToken).join('[credencial]');
  message = message.replace(/[^\s@]+@[^\s@]+/g, '[e-mail]');
  for (const text of redact) {
    if (text.length >= 2) message = message.split(text).join('[pagador]');
  }
  message = message.replace(/\s+/g, ' ').trim();
  if (message.length > MAX_ERROR_MESSAGE) message = `${message.slice(0, MAX_ERROR_MESSAGE)}…`;
  return { code, message };
}

/**
 * 4xx do cancelamento que quer dizer "a order não está mais cancelável" (ex.:
 * `order_already_canceled`, ou já `processed`). Acesso negado, id inexistente, tempo esgotado e
 * limite de requisições são falhas comuns.
 */
function isNotCancellableStatus(status: number): boolean {
  return status >= 400 && status < 500 && ![401, 403, 404, 408, 429].includes(status);
}

/**
 * Status da criação que provam que a order não existe: corpo inválido, credencial recusada e limite
 * de requisições. `402` fica de fora (é recusa com order), e qualquer outro também: na dúvida, a
 * falha é incerta.
 */
const NO_ORDER_STATUS = [400, 401, 403, 429];

/** Folga para trás na busca por referência, contra a diferença entre os relógios. */
const SEARCH_MARGIN_MS = 5 * 60_000;

/** Resposta do `GET /v1/orders` (busca). O status vem depois, da consulta pelo id. */
const orderSearchSchema = z.object({
  data: z.array(orderSchema.pick({ id: true, external_reference: true })).max(100),
});

interface RequestOptions {
  method: 'GET' | 'POST';
  path: string;
  /** Rota sem o id, para o log. */
  route: string;
  headers?: Record<string, string>;
  body?: unknown;
  /** Textos do pagador que nunca podem ir para o log. */
  redact?: string[];
  /** Status de erro cujo corpo é lido como resposta (o `402` da recusa do cartão). */
  acceptStatus?: number[];
}

/**
 * Cliente do Mercado Pago (API de Orders) com `fetch` nativo, sem SDK. Respostas validadas com
 * Zod; o que não passar no schema é falha do provedor. Timeout explícito em cada chamada e sem
 * retry: a criação repetida do Pix usa a mesma chave de idempotência, e cada tentativa no cartão
 * tem a própria (spec-045, decisão 22).
 */
export class MercadoPagoClient implements PixProvider {
  private readonly logger = new Logger(MercadoPagoClient.name);

  constructor(
    private readonly accessToken: string,
    /** Nome da marca ativa (spec-038), que o comprador vê na descrição do pagamento. */
    private readonly brandName: string,
    private readonly fetchFn: typeof fetch = fetch,
  ) {}

  async createPixPayment(input: CreatePixInput): Promise<CreatedPixPayment> {
    const amount = toAmount(input.amountCents);
    const body = {
      type: 'online',
      processing_mode: 'automatic',
      external_reference: input.orderId,
      description: `Pedido ${this.brandName} #${input.orderNumber}`,
      total_amount: amount,
      payer: { email: input.payerEmail, first_name: input.payerFirstName },
      transactions: {
        payments: [
          {
            amount,
            payment_method: { id: 'pix', type: 'bank_transfer' },
            expiration_time: input.expirationTime,
          },
        ],
      },
    };
    const json = await this.request({
      method: 'POST',
      path: '/v1/orders',
      route: '/v1/orders',
      headers: { 'X-Idempotency-Key': input.idempotencyKey },
      body,
      redact: [input.payerEmail, input.payerFirstName],
    });
    const parsed = createdOrderSchema.safeParse(json);
    if (!parsed.success) throw new PixProviderError('Resposta inesperada ao criar o Pix.');
    const { qr_code, qr_code_base64 } = parsed.data.transactions.payments[0].payment_method;
    return { ...toProviderPayment(parsed.data), qrCode: qr_code, qrCodeBase64: qr_code_base64 };
  }

  async createCardPayment(input: CreateCardInput): Promise<CreatedCardPayment> {
    const amount = toAmount(input.amountCents);
    const body = {
      type: 'online',
      processing_mode: 'automatic',
      external_reference: input.reference,
      description: `Pedido ${this.brandName} #${input.orderNumber}`,
      total_amount: amount,
      payer: {
        email: input.payerEmail,
        identification: { type: input.identification.type, number: input.identification.number },
      },
      transactions: {
        payments: [
          {
            amount,
            payment_method: {
              id: input.paymentMethodId,
              type: 'credit_card',
              token: input.token,
              installments: input.installments,
            },
          },
        ],
      },
    };
    const headers: Record<string, string> = { 'X-Idempotency-Key': input.idempotencyKey };
    if (input.deviceId) headers['X-meli-session-id'] = input.deviceId;
    const { json, status } = await this.requestWithStatus({
      method: 'POST',
      path: '/v1/orders',
      route: '/v1/orders',
      headers,
      body,
      redact: [input.payerEmail, input.token, input.identification.number],
      acceptStatus: [402],
    }).catch((err: unknown) => {
      if (err instanceof MercadoPagoHttpError && NO_ORDER_STATUS.includes(err.httpStatus)) {
        throw new PixProviderError(err.message, { noOrder: true });
      }
      throw err;
    });
    const candidates = [json];
    if (status === 402) {
      const failed = failedOrderBodySchema.safeParse(json);
      if (failed.success && failed.data.data !== undefined) candidates.unshift(failed.data.data);
    }
    for (const candidate of candidates) {
      const parsed = createdCardOrderSchema.safeParse(candidate);
      if (parsed.success) return toCreatedCard(parsed.data);
    }
    throw new PixProviderError(
      status === 402
        ? 'Resposta 402 sem order reconhecível ao criar o cartão.'
        : 'Resposta inesperada ao criar o cartão.',
    );
  }

  async getPayment(id: string): Promise<ProviderPayment> {
    if (!isOrderId(id)) throw new PixProviderError('Id de order inválido.');
    const json = await this.request({
      method: 'GET',
      path: `/v1/orders/${id}`,
      route: '/v1/orders/{id}',
    });
    return this.parseOrder(json, id, 'Resposta inesperada ao consultar o Pix.');
  }

  async findOrderId(reference: string, since: Date): Promise<string | null> {
    const query = new URLSearchParams({
      begin_date: new Date(since.getTime() - SEARCH_MARGIN_MS).toISOString(),
      end_date: new Date().toISOString(),
      external_reference: reference,
    });
    const json = await this.request({
      method: 'GET',
      path: `/v1/orders?${query.toString()}`,
      route: '/v1/orders',
    });
    const parsed = orderSearchSchema.safeParse(json);
    if (!parsed.success) throw new PixProviderError('Resposta inesperada ao buscar a order.');
    const { data } = parsed.data;
    if (data.length === 0) return null;
    // Uma referência, uma order. Order de outra referência quer dizer que o filtro não valeu, e
    // duas com a mesma não deviam existir: nos dois casos a busca não prova nada.
    if (data.length > 1 || data[0].external_reference !== reference) {
      throw new PixProviderError('A busca da order devolveu um resultado ambíguo.');
    }
    return data[0].id;
  }

  async cancelPayment(id: string): Promise<ProviderPayment> {
    if (!isOrderId(id)) throw new PixProviderError('Id de order inválido.');
    let json: unknown;
    try {
      json = await this.request({
        method: 'POST',
        path: `/v1/orders/${id}/cancel`,
        route: '/v1/orders/{id}/cancel',
        // Uma chave por order: repetir o cancelamento da mesma order é o mesmo pedido.
        headers: { 'X-Idempotency-Key': `otilc-pix-cancel-${id}` },
      });
    } catch (err) {
      if (err instanceof MercadoPagoHttpError && isNotCancellableStatus(err.httpStatus)) {
        throw new PixProviderError(err.message, { notCancellable: true });
      }
      throw err;
    }
    return this.parseOrder(json, id, 'Resposta inesperada ao cancelar o Pix.');
  }

  private parseOrder(json: unknown, id: string, message: string): ProviderPayment {
    const parsed = orderSchema.safeParse(json);
    if (!parsed.success) throw new PixProviderError(message);
    if (parsed.data.id !== id) throw new PixProviderError('O provedor devolveu outra order.');
    return toProviderPayment(parsed.data);
  }

  private async request(options: RequestOptions): Promise<unknown> {
    return (await this.requestWithStatus(options)).json;
  }

  private async requestWithStatus(
    options: RequestOptions,
  ): Promise<{ json: unknown; status: number }> {
    const { method, path, route, body } = options;
    const headers: Record<string, string> = {
      ...options.headers,
      Authorization: `Bearer ${this.accessToken}`,
    };
    if (method === 'POST') headers['Content-Type'] = 'application/json';
    let res: Response;
    try {
      res = await this.fetchFn(`${MP_API}${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (err) {
      const reason =
        err instanceof Error && err.name === 'TimeoutError' ? 'tempo esgotado' : 'rede';
      throw new PixProviderError(`Mercado Pago indisponível (${reason}).`);
    }
    const accepted = options.acceptStatus?.includes(res.status) ?? false;
    if (!res.ok && !accepted) {
      // Diagnóstico (achado 2 da spec-017): método, rota sem id, status, código e mensagem do
      // Mercado Pago. Nunca o token, o corpo inteiro nem dados do pagador.
      const errorBody: unknown = await res.json().catch(() => null);
      const { code, message } = errorDetail(errorBody, options.redact ?? [], this.accessToken);
      this.logger.warn(
        `Mercado Pago ${method} ${route} respondeu ${res.status}${code ? ` (${code})` : ''}${message ? `: ${message}` : ''}`,
      );
      throw new MercadoPagoHttpError(res.status, code);
    }
    try {
      return { json: await res.json(), status: res.status };
    } catch {
      throw new PixProviderError('Resposta do Mercado Pago não é JSON.');
    }
  }
}

function toCreatedCard(o: z.infer<typeof createdCardOrderSchema>): CreatedCardPayment {
  const transaction = o.transactions.payments[0];
  const lastDigits = transaction.card?.last_digits ?? null;
  const url = transaction.payment_method.transaction_security?.url ?? null;
  const challenge =
    o.status === 'action_required' && o.status_detail === 'pending_challenge' && url
      ? cardChargeSchema.shape.challengeUrl.safeParse(url)
      : null;
  return {
    ...toProviderPayment(o),
    cardBrand: transaction.payment_method.id,
    cardLastFour: lastDigits && /^\d{4}$/.test(lastDigits) ? lastDigits : null,
    challengeUrl: challenge?.success ? challenge.data : null,
  };
}

/** Centavos inteiros para o texto que a API de Orders espera (`25980` → `"259.80"`). */
function toAmount(cents: number): string {
  return `${Math.trunc(cents / 100)}.${String(cents % 100).padStart(2, '0')}`;
}
