ALTER TABLE "payments" ADD COLUMN "method" varchar(20) DEFAULT 'pix' NOT NULL;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "installments" integer;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "card_brand" varchar(30);--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "card_last_four" varchar(4);--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "decline_code" varchar(30);--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_method_valid" CHECK ("payments"."method" IN ('pix', 'credit_card'));--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_installments_range" CHECK ("payments"."installments" IS NULL OR "payments"."installments" BETWEEN 1 AND 12);--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_card_last_four_format" CHECK ("payments"."card_last_four" IS NULL OR "payments"."card_last_four" ~ '^[0-9]{4}$');--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_decline_code_valid" CHECK ("payments"."decline_code" IS NULL OR "payments"."decline_code" IN ('INSUFFICIENT_FUNDS', 'INVALID_DATA', 'REJECTED_BY_BANK', 'CALL_FOR_AUTHORIZE', 'INVALID_INSTALLMENTS', 'TRY_AGAIN', 'TRY_OTHER_CARD'));--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_pix_fields" CHECK ("payments"."method" <> 'pix' OR ("payments"."qr_code" IS NOT NULL AND "payments"."qr_code_base64" IS NOT NULL AND "payments"."installments" IS NULL AND "payments"."card_brand" IS NULL AND "payments"."card_last_four" IS NULL AND "payments"."decline_code" IS NULL));--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_card_fields" CHECK ("payments"."method" <> 'credit_card' OR ("payments"."installments" IS NOT NULL AND "payments"."card_brand" IS NOT NULL AND "payments"."qr_code" IS NULL AND "payments"."qr_code_base64" IS NULL));