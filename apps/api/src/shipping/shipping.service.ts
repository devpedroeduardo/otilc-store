import { Inject, Injectable, Logger, UnprocessableEntityException } from '@nestjs/common';
import {
  shippingMethodSchema,
  type CepLookupDto,
  type CheckoutShippingInput,
  type ShippingAddressInput,
  type ShippingMethod,
  type ShippingOptionDto,
  type ShippingQuoteDto,
  type ShippingQuoteRequest,
} from '@otilc/shared';
import { eq, inArray, lt } from 'drizzle-orm';
import { z } from 'zod';
import { ENV, shippingConfig, type Env, type ShippingConfig } from '../config/env';
import { DB, type Database } from '../db/client';
import { products, shippingQuotes, variants } from '../db/schema';
import { reportError } from '../observability/sentry';
import { lockOrder } from '../orders/lock-order';
import {
  CarrierQuoteError,
  SHIPPING_PROVIDER,
  type CarrierQuoteProvider,
} from './melhor-envio.client';
import { cartHash, cepInRanges, sortOptions } from './shipping-rules';
import { shippingError } from './shipping-errors';
import { CEP_PROVIDER, CepLookupError, type CepProvider } from './viacep.client';

/** A cotação vale 30 minutos (spec-044). */
export const QUOTE_TTL_MS = 30 * 60_000;

/** Frete escolhido, copiado da cotação gravada para o pedido. */
export interface OrderShippingSnapshot {
  method: ShippingMethod;
  serviceName: string;
  carrierName: string | null;
  deliveryDays: number;
  priceCents: number;
  pickupAddress: string | null;
  address: ShippingAddressInput | null;
}

/** Opções como foram gravadas em `shipping_quotes.options`: dado do banco, validado ao ler. */
const storedOptionsSchema = z.array(
  z.object({
    id: z.string().min(1).max(20),
    method: shippingMethodSchema,
    serviceName: z.string().min(1).max(80),
    carrierName: z.string().min(1).max(80).nullable(),
    priceCents: z.number().int().min(0),
    deliveryDays: z.number().int().min(0),
    pickupAddress: z.string().min(1).max(300).nullable(),
  }),
);

@Injectable()
export class ShippingService {
  private readonly logger = new Logger(ShippingService.name);
  private readonly config: ShippingConfig;

  constructor(
    @Inject(DB) private readonly db: Database,
    @Inject(ENV) env: Env,
    @Inject(SHIPPING_PROVIDER) private readonly carrier: CarrierQuoteProvider | null,
    @Inject(CEP_PROVIDER) private readonly cep: CepProvider,
  ) {
    this.config = shippingConfig(env);
  }

  /**
   * Cota o frete do carrinho para o CEP e grava a cotação. Preço, peso e medidas vêm do banco.
   * Falha do provedor não derruba a cotação: voltam as opções locais e `carrierQuoteFailed`.
   */
  async createQuote(input: ShippingQuoteRequest, now = new Date()): Promise<ShippingQuoteDto> {
    const items = lockOrder(input.items);
    const found = await this.db
      .select({
        variantId: variants.id,
        status: products.status,
        priceCents: products.priceCents,
        weightGrams: products.weightGrams,
        lengthCm: products.lengthCm,
        widthCm: products.widthCm,
        heightCm: products.heightCm,
      })
      .from(variants)
      .innerJoin(products, eq(products.id, variants.productId))
      .where(
        inArray(
          variants.id,
          items.map((i) => i.variantId),
        ),
      );
    const byId = new Map(found.map((f) => [f.variantId, f]));
    if (items.some((item) => byId.get(item.variantId)?.status !== 'ACTIVE')) {
      throw new UnprocessableEntityException(
        'Um dos produtos do carrinho não está mais disponível.',
      );
    }

    const options: ShippingOptionDto[] = [];
    const { pickup, local, carrier, handlingDays } = this.config;
    if (pickup) {
      options.push({
        id: 'pickup',
        method: 'pickup',
        serviceName: 'Retirada',
        carrierName: null,
        priceCents: 0,
        deliveryDays: pickup.days,
        pickupAddress: pickup.address,
      });
    }
    if (local && cepInRanges(input.cep, local.ranges)) {
      options.push({
        id: 'local',
        method: 'local',
        serviceName: 'Entrega local',
        carrierName: null,
        priceCents: local.priceCents,
        deliveryDays: local.days,
        pickupAddress: null,
      });
    }

    let carrierQuoteFailed = false;
    if (this.carrier && carrier) {
      try {
        const quotes = await this.carrier.quote({
          fromCep: carrier.originCep,
          toCep: input.cep,
          services: carrier.services,
          items: items.map((item) => {
            const v = byId.get(item.variantId)!;
            return {
              id: item.variantId,
              weightGrams: v.weightGrams,
              lengthCm: v.lengthCm,
              widthCm: v.widthCm,
              heightCm: v.heightCm,
              unitPriceCents: v.priceCents,
              quantity: item.quantity,
            };
          }),
        });
        const allowed = new Set(carrier.services);
        const seen = new Set<number>();
        for (const quote of quotes) {
          if (!allowed.has(quote.serviceId) || seen.has(quote.serviceId)) continue;
          seen.add(quote.serviceId);
          options.push({
            id: `carrier:${quote.serviceId}`,
            method: 'carrier',
            serviceName: quote.serviceName,
            carrierName: quote.carrierName,
            priceCents: quote.priceCents,
            deliveryDays: quote.deliveryDays + handlingDays,
            pickupAddress: null,
          });
        }
      } catch (err) {
        carrierQuoteFailed = true;
        // Só o motivo e o CEP de destino: nunca o token nem o endereço do cliente.
        const reason = err instanceof CarrierQuoteError ? err.message : 'erro inesperado';
        this.logger.warn(`Cotação do Melhor Envio falhou para o CEP ${input.cep}: ${reason}.`);
        reportError(new CarrierQuoteError(`Cotação do Melhor Envio falhou: ${reason}`), {
          area: 'shipping',
        });
      }
    }

    const sorted = sortOptions(options);
    const expiresAt = new Date(now.getTime() + QUOTE_TTL_MS);
    const [quote] = await this.db
      .insert(shippingQuotes)
      .values({
        cep: input.cep,
        cartHash: cartHash(items),
        options: sorted,
        carrierQuoteFailed,
        expiresAt,
      })
      .returning({ id: shippingQuotes.id });
    return {
      quoteId: quote.id,
      cep: input.cep,
      expiresAt: expiresAt.toISOString(),
      options: sorted,
      carrierQuoteFailed,
    };
  }

  /**
   * Confere a cotação escolhida no checkout e devolve o frete a copiar para o pedido. Roda antes
   * da transação de reserva e só lê o banco (nada de chamada externa). Qualquer divergência é
   * `409` com código, sem reservar estoque.
   */
  async resolveForOrder(
    shipping: CheckoutShippingInput,
    items: readonly { variantId: string; quantity: number }[],
    now = new Date(),
  ): Promise<OrderShippingSnapshot> {
    const [quote] = await this.db
      .select()
      .from(shippingQuotes)
      .where(eq(shippingQuotes.id, shipping.quoteId));
    if (!quote || quote.expiresAt.getTime() <= now.getTime()) {
      throw shippingError('SHIPPING_QUOTE_EXPIRED');
    }
    if (quote.cartHash !== cartHash(items)) throw shippingError('SHIPPING_QUOTE_MISMATCH');
    if (shipping.address && shipping.address.cep !== quote.cep) {
      throw shippingError('SHIPPING_QUOTE_MISMATCH');
    }
    const options = storedOptionsSchema.safeParse(quote.options);
    if (!options.success) {
      this.logger.error(`Cotação ${quote.id} com opções fora do formato no banco.`);
      throw shippingError('SHIPPING_QUOTE_EXPIRED');
    }
    const option = options.data.find((o) => o.id === shipping.optionId);
    if (!option) throw shippingError('SHIPPING_OPTION_UNAVAILABLE');
    return {
      method: option.method,
      serviceName: option.serviceName,
      carrierName: option.carrierName,
      deliveryDays: option.deliveryDays,
      priceCents: option.priceCents,
      pickupAddress: option.method === 'pickup' ? option.pickupAddress : null,
      address: option.method === 'pickup' ? null : shipping.address,
    };
  }

  /** Endereço pelo CEP (ViaCEP). Falha ou CEP inexistente: `found: false`, o cliente digita. */
  async lookupCep(cep: string): Promise<CepLookupDto> {
    const notFound: CepLookupDto = {
      cep,
      found: false,
      street: null,
      district: null,
      city: null,
      state: null,
    };
    try {
      const address = await this.cep.lookup(cep);
      return address ? { cep, found: true, ...address } : notFound;
    } catch (err) {
      const reason = err instanceof CepLookupError ? err.message : 'erro inesperado';
      this.logger.warn(`Consulta do CEP ${cep} no ViaCEP falhou: ${reason}.`);
      return notFound;
    }
  }

  /** Apaga cotações vencidas há mais de um dia. Devolve quantas saíram. */
  async deleteExpired(now = new Date()): Promise<number> {
    const cutoff = new Date(now.getTime() - 24 * 60 * 60_000);
    const deleted = await this.db
      .delete(shippingQuotes)
      .where(lt(shippingQuotes.expiresAt, cutoff))
      .returning({ id: shippingQuotes.id });
    return deleted.length;
  }
}
