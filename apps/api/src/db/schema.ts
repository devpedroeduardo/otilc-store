import { relations, sql } from 'drizzle-orm';
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  serial,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';

export const productStatus = pgEnum('product_status', ['ACTIVE', 'RESERVED', 'SOLD_OUT', 'DRAFT']);

export const orderStatus = pgEnum('order_status', [
  'PENDING_PAYMENT',
  'PAID',
  'CANCELED',
  'EXPIRED',
  'SHIPPED',
]);

export const adminRole = pgEnum('admin_role', ['OWNER', 'STAFF']);

/** Como o pedido chega ao cliente (spec-044). Nulo em pedidos anteriores ao frete. */
export const shippingMethod = pgEnum('shipping_method', ['pickup', 'local', 'carrier']);

export const paymentStatus = pgEnum('payment_status', [
  'PENDING',
  'APPROVED',
  'REJECTED',
  'CANCELLED',
  'REFUNDED',
]);

/** Pagamento aprovado que não pagou o pedido, ou desfeito depois. O estorno é manual (spec-014). */
export const paymentAlert = pgEnum('payment_alert', [
  'PAID_AFTER_EXPIRY',
  'AMOUNT_MISMATCH',
  // Pedido já pago (ou enviado) por outro caminho, como o painel.
  'DUPLICATE_PAYMENT',
  // Estornado ou contestado depois de pago, ou contestado antes; o pedido não muda (spec-015, spec-029).
  'PAYMENT_REVERSED',
  // A conciliação fez 8 consultas seguidas sem resultado (erro ou resposta sem classificação numa cobrança PENDING) e parou (spec-020, spec-028).
  'RECONCILIATION_STOPPED',
]);

export const categories = pgTable('categories', {
  id: serial('id').primaryKey(),
  slug: varchar('slug', { length: 40 }).notNull().unique(),
  name: varchar('name', { length: 80 }).notNull(),
  position: integer('position').notNull().default(0),
});

export const products = pgTable(
  'products',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    slug: varchar('slug', { length: 120 }).notNull().unique(),
    name: varchar('name', { length: 160 }).notNull(),
    brand: varchar('brand', { length: 120 }),
    description: text('description'),
    note: varchar('note', { length: 240 }),
    // Dinheiro sempre em centavos (inteiro).
    priceCents: integer('price_cents').notNull(),
    // Condição de peça seminova, de 0,0 a 10,0. Nulo para peça nova.
    condition: numeric('condition', { precision: 3, scale: 1 }),
    status: productStatus('status').notNull().default('ACTIVE'),
    featured: boolean('featured').notNull().default(false),
    // Peso e medidas já embalado, para a cotação do frete (spec-044). O default cobre os produtos
    // que existiam antes da coluna.
    weightGrams: integer('weight_grams').notNull().default(300),
    lengthCm: integer('length_cm').notNull().default(30),
    widthCm: integer('width_cm').notNull().default(25),
    heightCm: integer('height_cm').notNull().default(4),
    categoryId: integer('category_id')
      .notNull()
      .references(() => categories.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('products_category_idx').on(t.categoryId),
    check('products_price_positive', sql`${t.priceCents} > 0`),
    check(
      'products_condition_range',
      sql`${t.condition} IS NULL OR ${t.condition} BETWEEN 0 AND 10`,
    ),
    check(
      'products_package_positive',
      sql`${t.weightGrams} > 0 AND ${t.lengthCm} > 0 AND ${t.widthCm} > 0 AND ${t.heightCm} > 0`,
    ),
  ],
);

/**
 * Cada combinação de tamanho e cor tem o próprio estoque.
 * `reserved` guarda as unidades presas em pedidos que aguardam pagamento.
 * As restrições CHECK garantem no banco que nunca se reserva mais do que existe.
 */
export const variants = pgTable(
  'variants',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    productId: uuid('product_id')
      .notNull()
      .references(() => products.id, { onDelete: 'cascade' }),
    sku: varchar('sku', { length: 64 }).notNull().unique(),
    size: varchar('size', { length: 20 }).notNull(),
    color: varchar('color', { length: 40 }),
    stock: integer('stock').notNull().default(0),
    reserved: integer('reserved').notNull().default(0),
  },
  (t) => [
    index('variants_product_idx').on(t.productId),
    // NULLS NOT DISTINCT: duas variações do mesmo produto e tamanho sem cor também colidem.
    unique('variants_product_size_color_idx').on(t.productId, t.size, t.color).nullsNotDistinct(),
    check('variants_stock_non_negative', sql`${t.stock} >= 0`),
    check('variants_reserved_range', sql`${t.reserved} >= 0 AND ${t.reserved} <= ${t.stock}`),
  ],
);

export const productImages = pgTable(
  'product_images',
  {
    id: serial('id').primaryKey(),
    productId: uuid('product_id')
      .notNull()
      .references(() => products.id, { onDelete: 'cascade' }),
    url: varchar('url', { length: 300 }).notNull(),
    alt: varchar('alt', { length: 200 }).notNull(),
    position: integer('position').notNull().default(0),
  },
  (t) => [index('product_images_product_idx').on(t.productId)],
);

export const orders = pgTable(
  'orders',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    // Número curto e sequencial para o cliente e para o atendimento.
    number: serial('number').notNull().unique(),
    status: orderStatus('status').notNull().default('PENDING_PAYMENT'),
    customerName: varchar('customer_name', { length: 120 }).notNull(),
    customerEmail: varchar('customer_email', { length: 160 }).notNull(),
    customerPhone: varchar('customer_phone', { length: 20 }).notNull(),
    totalCents: integer('total_cents').notNull(),
    // Frete (spec-044): total = subtotal + frete. `subtotal_cents` nulo só em pedido anterior ao
    // frete (ou gravado pela versão anterior da API durante o deploy): ali o subtotal é o total.
    subtotalCents: integer('subtotal_cents'),
    shippingCents: integer('shipping_cents').notNull().default(0),
    // Cópia da opção escolhida na cotação: o pedido não muda se a cotação ou a env mudarem.
    shippingMethod: shippingMethod('shipping_method'),
    shippingService: varchar('shipping_service', { length: 80 }),
    shippingCarrier: varchar('shipping_carrier', { length: 80 }),
    shippingDays: integer('shipping_days'),
    shippingPickupAddress: varchar('shipping_pickup_address', { length: 300 }),
    // Endereço de entrega (nulo na retirada). Dado pessoal: nunca vai para o log.
    shipCep: varchar('ship_cep', { length: 8 }),
    shipStreet: varchar('ship_street', { length: 160 }),
    shipNumber: varchar('ship_number', { length: 20 }),
    shipComplement: varchar('ship_complement', { length: 80 }),
    shipDistrict: varchar('ship_district', { length: 80 }),
    shipCity: varchar('ship_city', { length: 80 }),
    shipState: varchar('ship_state', { length: 2 }),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('orders_status_expires_idx').on(t.status, t.expiresAt),
    check('orders_total_positive', sql`${t.totalCents} > 0`),
    check('orders_shipping_non_negative', sql`${t.shippingCents} >= 0`),
    check('orders_total_matches', sql`${t.totalCents} = ${t.subtotalCents} + ${t.shippingCents}`),
    // Sem subtotal (pedido antigo), sem frete.
    check(
      'orders_legacy_without_shipping',
      sql`${t.subtotalCents} IS NOT NULL OR (${t.shippingCents} = 0 AND ${t.shippingMethod} IS NULL)`,
    ),
    // CHECK aceita NULL como verdadeiro: cada coluna obrigatória tem IS NOT NULL explícito.
    check(
      'orders_shipping_complete',
      sql`${t.shippingMethod} IS NULL OR (${t.subtotalCents} IS NOT NULL AND ${t.shippingService} IS NOT NULL AND ${t.shippingDays} IS NOT NULL AND ${t.shippingDays} >= 0)`,
    ),
    check(
      'orders_shipping_destination',
      sql`${t.shippingMethod} IS NULL
        OR (${t.shippingMethod} = 'pickup' AND ${t.shippingPickupAddress} IS NOT NULL AND ${t.shipCep} IS NULL)
        OR (${t.shippingMethod} <> 'pickup' AND ${t.shipCep} IS NOT NULL AND ${t.shipCep} ~ '^[0-9]{8}$'
          AND ${t.shipStreet} IS NOT NULL AND ${t.shipNumber} IS NOT NULL AND ${t.shipDistrict} IS NOT NULL
          AND ${t.shipCity} IS NOT NULL AND ${t.shipState} IS NOT NULL AND ${t.shipState} ~ '^[A-Z]{2}$')`,
    ),
  ],
);

/**
 * Cotação de frete gravada pela API (spec-044). O checkout manda só o id e o da opção; o preço
 * do frete sai daqui, nunca do navegador. `cart_hash` é o SHA-256 das linhas `variantId:quantidade`
 * somadas e ordenadas: o pedido precisa ter exatamente o carrinho cotado.
 */
export const shippingQuotes = pgTable(
  'shipping_quotes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    cep: varchar('cep', { length: 8 }).notNull(),
    cartHash: varchar('cart_hash', { length: 64 }).notNull(),
    // Lista de ShippingOptionDto (packages/shared/src/shipping.ts), validada de novo ao ler.
    options: jsonb('options').notNull(),
    carrierQuoteFailed: boolean('carrier_quote_failed').notNull().default(false),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('shipping_quotes_expires_idx').on(t.expiresAt),
    check('shipping_quotes_cep_digits', sql`${t.cep} ~ '^[0-9]{8}$'`),
    check('shipping_quotes_cart_hash_hex', sql`${t.cartHash} ~ '^[0-9a-f]{64}$'`),
    check('shipping_quotes_options_array', sql`jsonb_typeof(${t.options}) = 'array'`),
  ],
).enableRLS();

export const orderItems = pgTable(
  'order_items',
  {
    id: serial('id').primaryKey(),
    orderId: uuid('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'cascade' }),
    variantId: uuid('variant_id')
      .notNull()
      .references(() => variants.id),
    // Cópia do nome, tamanho e preço no momento da compra: o pedido não muda se o produto mudar.
    productName: varchar('product_name', { length: 160 }).notNull(),
    size: varchar('size', { length: 20 }).notNull(),
    unitPriceCents: integer('unit_price_cents').notNull(),
    quantity: integer('quantity').notNull(),
  },
  (t) => [
    index('order_items_order_idx').on(t.orderId),
    check('order_items_quantity_positive', sql`${t.quantity} > 0`),
  ],
);

/** Usuários do painel administrativo. Criados só pelo script de linha de comando (ADR 0002). */
export const adminUsers = pgTable(
  'admin_users',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    email: varchar('email', { length: 160 }).notNull().unique(),
    name: varchar('name', { length: 120 }).notNull(),
    // Hash scrypt com sal aleatório. Nunca sai da API.
    passwordHash: text('password_hash').notNull(),
    role: adminRole('role').notNull(),
    active: boolean('active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [check('admin_users_email_lowercase', sql`${t.email} = lower(${t.email})`)],
);

/**
 * Sessões do painel. Guarda só o hash SHA-256 (hex, 64 caracteres) do token do cookie:
 * vazar a tabela não permite se passar por um admin.
 */
export const adminSessions = pgTable(
  'admin_sessions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tokenHash: varchar('token_hash', { length: 64 }).notNull().unique(),
    userId: uuid('user_id')
      .notNull()
      .references(() => adminUsers.id, { onDelete: 'cascade' }),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('admin_sessions_expires_idx').on(t.expiresAt),
    index('admin_sessions_user_idx').on(t.userId),
  ],
);

/**
 * Cobranças no Mercado Pago, Pix ou cartão de crédito (spec-045). O status vem só da consulta à API
 * do provedor, nunca do corpo do webhook. No máximo uma cobrança PENDING por pedido, de qualquer
 * meio (índice único parcial). Do cartão, só bandeira, parcelas, últimos 4 dígitos e o código da
 * recusa: nunca token, número, validade, CVV, titular ou documento.
 * RLS ligado sem regra de acesso, como as demais tabelas (spec-010).
 */
export const payments = pgTable(
  'payments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orderId: uuid('order_id')
      .notNull()
      .references(() => orders.id),
    provider: varchar('provider', { length: 20 }).notNull().default('mercadopago'),
    providerPaymentId: varchar('provider_payment_id', { length: 64 }).notNull().unique(),
    status: paymentStatus('status').notNull(),
    // Meio de pagamento (spec-045). As cobranças de antes dele são Pix.
    method: varchar('method', { length: 20 }).notNull().default('pix'),
    // Só cartão: parcelas, bandeira (`payment_method.id` do Mercado Pago), últimos 4 dígitos e o
    // código curto da recusa (`cardDeclineCodeSchema`).
    installments: integer('installments'),
    cardBrand: varchar('card_brand', { length: 30 }),
    cardLastFour: varchar('card_last_four', { length: 4 }),
    declineCode: varchar('decline_code', { length: 30 }),
    // Cópia do total do pedido no momento da cobrança, em centavos.
    amountCents: integer('amount_cents').notNull(),
    qrCode: text('qr_code'),
    qrCodeBase64: text('qr_code_base64'),
    // Validade do Pix no provedor (ver pix-expiration.ts); o prazo do pedido é orders.expires_at.
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    // Última consulta sob demanda ao provedor (limite de frequência por pedido).
    lastCheckedAt: timestamp('last_checked_at', { withTimezone: true }),
    // Falhas consecutivas da consulta na conciliação e quando ela pode tentar de novo (spec-020).
    checkFailures: integer('check_failures').notNull().default(0),
    nextCheckAt: timestamp('next_check_at', { withTimezone: true }),
    // Primeiro alerta do pagamento, nunca sobrescrito; o histórico completo é payment_alerts.
    alert: paymentAlert('alert'),
    approvedAt: timestamp('approved_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('payments_order_idx').on(t.orderId),
    uniqueIndex('payments_one_pending_per_order_idx')
      .on(t.orderId)
      .where(sql`${t.status} = 'PENDING'`),
    // Varredura da conciliação (spec-015): PENDING recentes e APPROVED da última semana.
    index('payments_status_created_idx').on(t.status, t.createdAt),
    check('payments_provider_valid', sql`${t.provider} = 'mercadopago'`),
    check('payments_amount_positive', sql`${t.amountCents} > 0`),
    check('payments_check_failures_non_negative', sql`${t.checkFailures} >= 0`),
    check('payments_method_valid', sql`${t.method} IN ('pix', 'credit_card')`),
    check(
      'payments_installments_range',
      sql`${t.installments} IS NULL OR ${t.installments} BETWEEN 1 AND 12`,
    ),
    check(
      'payments_card_last_four_format',
      sql`${t.cardLastFour} IS NULL OR ${t.cardLastFour} ~ '^[0-9]{4}$'`,
    ),
    check(
      'payments_decline_code_valid',
      sql`${t.declineCode} IS NULL OR ${t.declineCode} IN ('INSUFFICIENT_FUNDS', 'INVALID_DATA', 'REJECTED_BY_BANK', 'CALL_FOR_AUTHORIZE', 'INVALID_INSTALLMENTS', 'TRY_AGAIN', 'TRY_OTHER_CARD')`,
    ),
    // Pix sempre com o QR; os campos de cartão só no cartão, e nele parcelas e bandeira são obrigatórias.
    check(
      'payments_pix_fields',
      sql`${t.method} <> 'pix' OR (${t.qrCode} IS NOT NULL AND ${t.qrCodeBase64} IS NOT NULL AND ${t.installments} IS NULL AND ${t.cardBrand} IS NULL AND ${t.cardLastFour} IS NULL AND ${t.declineCode} IS NULL)`,
    ),
    check(
      'payments_card_fields',
      sql`${t.method} <> 'credit_card' OR (${t.installments} IS NOT NULL AND ${t.cardBrand} IS NOT NULL AND ${t.qrCode} IS NULL AND ${t.qrCodeBase64} IS NULL)`,
    ),
  ],
).enableRLS();

/**
 * Notificações do webhook já processadas, pelo `x-request-id`. Gravada na mesma transação da
 * mudança de status: se algo falhar, nada é gravado e o reenvio do Mercado Pago é processado.
 */
export const paymentNotifications = pgTable('payment_notifications', {
  id: uuid('id').primaryKey().defaultRandom(),
  requestId: varchar('request_id', { length: 128 }).notNull().unique(),
  providerPaymentId: varchar('provider_payment_id', { length: 64 }).notNull(),
  receivedAt: timestamp('received_at', { withTimezone: true }).notNull().defaultNow(),
}).enableRLS();

/**
 * Histórico de alertas dos pagamentos (spec-015): eles se acumulam, nenhum substitui outro.
 * `UNIQUE (payment_id, alert)` torna a gravação idempotente. O admin marca um alerta como
 * resolvido no painel (spec-018); se o mesmo alerta se repete depois, ele é reaberto.
 */
export const paymentAlerts = pgTable(
  'payment_alerts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    paymentId: uuid('payment_id')
      .notNull()
      .references(() => payments.id),
    alert: paymentAlert('alert').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
    // Quem resolveu; fica nulo se o admin for removido (a data da resolução continua).
    resolvedBy: uuid('resolved_by').references(() => adminUsers.id, { onDelete: 'set null' }),
  },
  (t) => [
    unique('payment_alerts_payment_alert_unique').on(t.paymentId, t.alert),
    // Lista de abertos do painel, do mais novo para o mais antigo.
    index('payment_alerts_open_created_idx')
      .on(t.createdAt)
      .where(sql`${t.resolvedAt} IS NULL`),
    check(
      'payment_alerts_resolved_by_needs_resolved_at',
      sql`${t.resolvedBy} IS NULL OR ${t.resolvedAt} IS NOT NULL`,
    ),
  ],
).enableRLS();

/**
 * Outbox dos e-mails da loja (spec-036). A linha entra na mesma transação que muda o pedido para
 * PAID; o envio acontece depois, fora dela (`EmailOutboxService`). `UNIQUE (order_id, kind)`
 * garante um e-mail de cada tipo por pedido, mesmo com o pagamento reprocessado.
 * `attempts` conta as tentativas já começadas; `next_attempt_at` é quando a linha pode ser
 * reivindicada de novo (backoff, ou o prazo de uma reivindicação em andamento).
 */
export const emailOutbox = pgTable(
  'email_outbox',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orderId: uuid('order_id')
      .notNull()
      .references(() => orders.id),
    kind: varchar('kind', { length: 40 }).notNull(),
    status: varchar('status', { length: 10 }).notNull().default('pending'),
    attempts: integer('attempts').notNull().default(0),
    nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }).notNull().defaultNow(),
    // Motivo curto da última falha (status HTTP, código do provedor). Nunca dados do cliente.
    lastError: varchar('last_error', { length: 200 }),
    providerMessageId: varchar('provider_message_id', { length: 100 }),
    sentAt: timestamp('sent_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('email_outbox_order_kind_unique').on(t.orderId, t.kind),
    // Varredura do worker: só as pendentes, pela próxima tentativa.
    index('email_outbox_pending_idx')
      .on(t.nextAttemptAt)
      .where(sql`${t.status} = 'pending'`),
    check('email_outbox_kind_valid', sql`${t.kind} IN ('order_confirmation')`),
    check('email_outbox_status_valid', sql`${t.status} IN ('pending', 'sent', 'failed')`),
    check('email_outbox_attempts_non_negative', sql`${t.attempts} >= 0`),
    check('email_outbox_sent_has_sent_at', sql`${t.status} <> 'sent' OR ${t.sentAt} IS NOT NULL`),
  ],
).enableRLS();

export const categoriesRelations = relations(categories, ({ many }) => ({
  products: many(products),
}));

export const productsRelations = relations(products, ({ one, many }) => ({
  category: one(categories, { fields: [products.categoryId], references: [categories.id] }),
  variants: many(variants),
  images: many(productImages),
}));

export const variantsRelations = relations(variants, ({ one }) => ({
  product: one(products, { fields: [variants.productId], references: [products.id] }),
}));

export const productImagesRelations = relations(productImages, ({ one }) => ({
  product: one(products, { fields: [productImages.productId], references: [products.id] }),
}));

export const ordersRelations = relations(orders, ({ many }) => ({
  items: many(orderItems),
}));

export const orderItemsRelations = relations(orderItems, ({ one }) => ({
  order: one(orders, { fields: [orderItems.orderId], references: [orders.id] }),
  variant: one(variants, { fields: [orderItems.variantId], references: [variants.id] }),
}));

export const adminUsersRelations = relations(adminUsers, ({ many }) => ({
  sessions: many(adminSessions),
}));

export const adminSessionsRelations = relations(adminSessions, ({ one }) => ({
  user: one(adminUsers, { fields: [adminSessions.userId], references: [adminUsers.id] }),
}));
