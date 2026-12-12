-- Sending products to the community catalog (data-model §13 2026-12-11, D4 S3): a product's send
-- state with a copy of what was sent, the last lookup answer, the catalog facts it was copied with,
-- and dismissed corrections. Existing products start at send state 'none' with nothing cached.
CREATE TABLE `catalog_dismissed_corrections` (
	`id` text PRIMARY KEY NOT NULL,
	`collection_id` text NOT NULL,
	`product_id` text NOT NULL,
	`field` text NOT NULL,
	`value` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`collection_id`) REFERENCES `collections`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`product_id`) REFERENCES `products`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `catalog_dismissed_corrections_uq` ON `catalog_dismissed_corrections` (`product_id`,`field`,`value`);--> statement-breakpoint
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_products` (
	`id` text PRIMARY KEY NOT NULL,
	`collection_id` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`created_by` text,
	`version` integer DEFAULT 1 NOT NULL,
	`deleted_at` integer,
	`category` text NOT NULL,
	`manufacturer_id` text,
	`product_line_id` text,
	`catalog_number_raw` text,
	`catalog_number_norm` text,
	`scale_id` text,
	`name` text NOT NULL,
	`description` text,
	`prototype_model_id` text,
	`car_type_id` text,
	`track_system_id` text,
	`factory_road_name_id` text,
	`factory_road_number` text,
	`factory_reporting_mark` text,
	`factory_road_number_norm` text,
	`factory_paint_scheme_id` text,
	`release_label` text,
	`release_on` text,
	`release_precision` text,
	`msrp_minor` integer,
	`msrp_currency` text,
	`pieces_per_pack` integer DEFAULT 1 NOT NULL,
	`is_kit` integer DEFAULT false NOT NULL,
	`attributes` text NOT NULL,
	`source` text DEFAULT 'local' NOT NULL,
	`community_id` text,
	`community_revision` integer,
	`community_licence` text,
	`community_credit` text,
	`local_overrides` text NOT NULL,
	`community_facts` text,
	`catalog_send_state` text DEFAULT 'none' NOT NULL,
	`catalog_send_state_at` integer,
	`catalog_submission_id` text,
	`catalog_sent` text,
	`catalog_review_note` text,
	`catalog_lookup` text,
	`catalog_lookup_at` integer,
	FOREIGN KEY (`collection_id`) REFERENCES `collections`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`manufacturer_id`) REFERENCES `manufacturers`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`product_line_id`) REFERENCES `product_lines`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`scale_id`) REFERENCES `scales`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`prototype_model_id`) REFERENCES `reference_values`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`car_type_id`) REFERENCES `reference_values`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`track_system_id`) REFERENCES `reference_values`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`factory_road_name_id`) REFERENCES `road_names`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`factory_paint_scheme_id`) REFERENCES `reference_values`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "products_category_check" CHECK("__new_products"."category" in ('locomotive', 'rolling_stock', 'structure', 'track', 'electronics', 'scenery', 'vehicle', 'figure', 'accessory')),
	CONSTRAINT "products_release_precision_check" CHECK("__new_products"."release_precision" in ('day', 'month', 'quarter', 'year')),
	CONSTRAINT "products_is_kit_check" CHECK("__new_products"."is_kit" in (0, 1)),
	CONSTRAINT "products_attributes_check" CHECK(json_valid("__new_products"."attributes")),
	CONSTRAINT "products_source_check" CHECK("__new_products"."source" in ('local', 'community')),
	CONSTRAINT "products_local_overrides_check" CHECK(json_valid("__new_products"."local_overrides")),
	CONSTRAINT "products_community_facts_check" CHECK(json_valid("__new_products"."community_facts")),
	CONSTRAINT "products_catalog_send_state_check" CHECK("__new_products"."catalog_send_state" in ('none', 'dismissed', 'submitted', 'approved', 'rejected')),
	CONSTRAINT "products_catalog_sent_check" CHECK(json_valid("__new_products"."catalog_sent")),
	CONSTRAINT "products_catalog_lookup_check" CHECK(json_valid("__new_products"."catalog_lookup")),
	CONSTRAINT "products_msrp_minor_currency_check" CHECK(("__new_products"."msrp_minor" is null) = ("__new_products"."msrp_currency" is null)),
	CONSTRAINT "products_pieces_per_pack_check" CHECK("__new_products"."pieces_per_pack" >= 1)
);
--> statement-breakpoint
INSERT INTO `__new_products`("id", "collection_id", "created_at", "updated_at", "created_by", "version", "deleted_at", "category", "manufacturer_id", "product_line_id", "catalog_number_raw", "catalog_number_norm", "scale_id", "name", "description", "prototype_model_id", "car_type_id", "track_system_id", "factory_road_name_id", "factory_road_number", "factory_reporting_mark", "factory_road_number_norm", "factory_paint_scheme_id", "release_label", "release_on", "release_precision", "msrp_minor", "msrp_currency", "pieces_per_pack", "is_kit", "attributes", "source", "community_id", "community_revision", "community_licence", "community_credit", "local_overrides") SELECT "id", "collection_id", "created_at", "updated_at", "created_by", "version", "deleted_at", "category", "manufacturer_id", "product_line_id", "catalog_number_raw", "catalog_number_norm", "scale_id", "name", "description", "prototype_model_id", "car_type_id", "track_system_id", "factory_road_name_id", "factory_road_number", "factory_reporting_mark", "factory_road_number_norm", "factory_paint_scheme_id", "release_label", "release_on", "release_precision", "msrp_minor", "msrp_currency", "pieces_per_pack", "is_kit", "attributes", "source", "community_id", "community_revision", "community_licence", "community_credit", "local_overrides" FROM `products`;--> statement-breakpoint
DROP TABLE `products`;--> statement-breakpoint
ALTER TABLE `__new_products` RENAME TO `products`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE INDEX `products_catalog_idx` ON `products` (`collection_id`,`manufacturer_id`,`catalog_number_norm`);--> statement-breakpoint
CREATE INDEX `products_road_number_idx` ON `products` (`collection_id`,`factory_road_number_norm`);--> statement-breakpoint
CREATE INDEX `products_community_idx` ON `products` (`collection_id`,`community_id`);