CREATE TYPE "public"."shipping_method" AS ENUM('pickup', 'local', 'carrier');--> statement-breakpoint
CREATE TABLE "shipping_quotes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"cep" varchar(8) NOT NULL,
	"cart_hash" varchar(64) NOT NULL,
	"options" jsonb NOT NULL,
	"carrier_quote_failed" boolean DEFAULT false NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "shipping_quotes_cep_digits" CHECK ("shipping_quotes"."cep" ~ '^[0-9]{8}$'),
	CONSTRAINT "shipping_quotes_cart_hash_hex" CHECK ("shipping_quotes"."cart_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "shipping_quotes_options_array" CHECK (jsonb_typeof("shipping_quotes"."options") = 'array')
);
--> statement-breakpoint
ALTER TABLE "shipping_quotes" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "subtotal_cents" integer;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "shipping_cents" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "shipping_method" "shipping_method";--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "shipping_service" varchar(80);--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "shipping_carrier" varchar(80);--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "shipping_days" integer;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "shipping_pickup_address" varchar(300);--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "ship_cep" varchar(8);--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "ship_street" varchar(160);--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "ship_number" varchar(20);--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "ship_complement" varchar(80);--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "ship_district" varchar(80);--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "ship_city" varchar(80);--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "ship_state" varchar(2);--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "weight_grams" integer DEFAULT 300 NOT NULL;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "length_cm" integer DEFAULT 30 NOT NULL;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "width_cm" integer DEFAULT 25 NOT NULL;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "height_cm" integer DEFAULT 4 NOT NULL;--> statement-breakpoint
CREATE INDEX "shipping_quotes_expires_idx" ON "shipping_quotes" USING btree ("expires_at");--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_shipping_non_negative" CHECK ("orders"."shipping_cents" >= 0);--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_total_matches" CHECK ("orders"."total_cents" = "orders"."subtotal_cents" + "orders"."shipping_cents");--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_legacy_without_shipping" CHECK ("orders"."subtotal_cents" IS NOT NULL OR ("orders"."shipping_cents" = 0 AND "orders"."shipping_method" IS NULL));--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_shipping_complete" CHECK ("orders"."shipping_method" IS NULL OR ("orders"."subtotal_cents" IS NOT NULL AND "orders"."shipping_service" IS NOT NULL AND "orders"."shipping_days" IS NOT NULL AND "orders"."shipping_days" >= 0));--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_shipping_destination" CHECK ("orders"."shipping_method" IS NULL
        OR ("orders"."shipping_method" = 'pickup' AND "orders"."shipping_pickup_address" IS NOT NULL AND "orders"."ship_cep" IS NULL)
        OR ("orders"."shipping_method" <> 'pickup' AND "orders"."ship_cep" IS NOT NULL AND "orders"."ship_cep" ~ '^[0-9]{8}$'
          AND "orders"."ship_street" IS NOT NULL AND "orders"."ship_number" IS NOT NULL AND "orders"."ship_district" IS NOT NULL
          AND "orders"."ship_city" IS NOT NULL AND "orders"."ship_state" IS NOT NULL AND "orders"."ship_state" ~ '^[A-Z]{2}$'));--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "products_package_positive" CHECK ("products"."weight_grams" > 0 AND "products"."length_cm" > 0 AND "products"."width_cm" > 0 AND "products"."height_cm" > 0);--> statement-breakpoint
-- Pedidos anteriores ao frete: subtotal = total, frete 0 e método nulo (spec-044).
UPDATE "orders" SET "subtotal_cents" = "total_cents" WHERE "subtotal_cents" IS NULL;
