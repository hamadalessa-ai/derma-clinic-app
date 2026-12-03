ALTER TABLE "tenant_settings" ADD COLUMN "vat_mode" text DEFAULT 'none' NOT NULL;--> statement-breakpoint
ALTER TABLE "tenant_settings" ADD COLUMN "vat_percent" smallint DEFAULT 15 NOT NULL;--> statement-breakpoint
ALTER TABLE "visit_checkouts" ADD COLUMN "manual_discount_halalas" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "visit_checkouts" ADD COLUMN "discount_reason" text;--> statement-breakpoint
ALTER TABLE "visit_checkouts" ADD COLUMN "vat_halalas" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "visit_checkouts" ADD COLUMN "vat_mode" text DEFAULT 'none' NOT NULL;--> statement-breakpoint
ALTER TABLE "visit_checkouts" ADD CONSTRAINT "visit_checkouts_manual_discount" CHECK ("visit_checkouts"."manual_discount_halalas" >= 0 and "visit_checkouts"."vat_halalas" >= 0 and ("visit_checkouts"."manual_discount_halalas" = 0 or length(trim("visit_checkouts"."discount_reason")) >= 2) and "visit_checkouts"."vat_mode" in ('none', 'included', 'added'));