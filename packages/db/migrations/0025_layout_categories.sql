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
	CONSTRAINT "products_msrp_minor_currency_check" CHECK(("__new_products"."msrp_minor" is null) = ("__new_products"."msrp_currency" is null)),
	CONSTRAINT "products_pieces_per_pack_check" CHECK("__new_products"."pieces_per_pack" >= 1)
);
--> statement-breakpoint
INSERT INTO `__new_products`("id", "collection_id", "created_at", "updated_at", "created_by", "version", "deleted_at", "category", "manufacturer_id", "product_line_id", "catalog_number_raw", "catalog_number_norm", "scale_id", "name", "description", "prototype_model_id", "car_type_id", "track_system_id", "factory_road_name_id", "factory_road_number", "factory_reporting_mark", "factory_road_number_norm", "factory_paint_scheme_id", "release_label", "release_on", "release_precision", "msrp_minor", "msrp_currency", "pieces_per_pack", "is_kit", "attributes", "source", "community_id", "community_revision", "community_licence", "community_credit", "local_overrides") SELECT "id", "collection_id", "created_at", "updated_at", "created_by", "version", "deleted_at", "category", "manufacturer_id", "product_line_id", "catalog_number_raw", "catalog_number_norm", "scale_id", "name", "description", "prototype_model_id", "car_type_id", "track_system_id", "factory_road_name_id", "factory_road_number", "factory_reporting_mark", "factory_road_number_norm", "factory_paint_scheme_id", "release_label", "release_on", "release_precision", "msrp_minor", "msrp_currency", "pieces_per_pack", "is_kit", "attributes", "source", "community_id", "community_revision", "community_licence", "community_credit", "local_overrides" FROM `products`;--> statement-breakpoint
DROP TABLE `products`;--> statement-breakpoint
ALTER TABLE `__new_products` RENAME TO `products`;--> statement-breakpoint
CREATE INDEX `products_catalog_idx` ON `products` (`collection_id`,`manufacturer_id`,`catalog_number_norm`);--> statement-breakpoint
CREATE INDEX `products_road_number_idx` ON `products` (`collection_id`,`factory_road_number_norm`);--> statement-breakpoint
CREATE INDEX `products_community_idx` ON `products` (`collection_id`,`community_id`);--> statement-breakpoint
CREATE TABLE `__new_items` (
	`id` text PRIMARY KEY NOT NULL,
	`collection_id` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`created_by` text,
	`version` integer DEFAULT 1 NOT NULL,
	`deleted_at` integer,
	`category` text NOT NULL,
	`product_id` text,
	`name` text,
	`tracking_mode` text DEFAULT 'unit' NOT NULL,
	`role` text DEFAULT 'normal' NOT NULL,
	`part_of_item_id` text,
	`cost_weight` integer DEFAULT 1 NOT NULL,
	`mounted_on_item_id` text,
	`status` text NOT NULL,
	`status_changed_at` integer NOT NULL,
	`draft_source` text,
	`eta_on` text,
	`eta_precision` text,
	`wishlist_max_price_minor` integer,
	`wishlist_currency` text,
	`wishlist_priority` integer,
	`delivered_road_name_id` text,
	`delivered_road_number` text,
	`delivered_reporting_mark` text,
	`delivered_road_number_norm` text,
	`current_road_name_id` text,
	`current_road_number` text,
	`current_reporting_mark` text,
	`current_road_number_norm` text,
	`current_paint_scheme_id` text,
	`is_weathered` integer DEFAULT false NOT NULL,
	`condition_grade` integer,
	`condition_note` text,
	`packaging_type_id` text,
	`box_condition_grade` integer,
	`location_id` text,
	`owner_member_id` text,
	`serial_number` text,
	`box_barcode` text,
	`acquisition_type` text DEFAULT 'purchase' NOT NULL,
	`acquired_on` text,
	`acquired_precision` text,
	`cost_status` text DEFAULT 'unknown' NOT NULL,
	`price_paid_minor` integer,
	`price_paid_currency` text,
	`estimated_cost_minor` integer,
	`estimated_cost_currency` text,
	`for_sale` integer DEFAULT false NOT NULL,
	`asking_price_minor` integer,
	`asking_currency` text,
	`notes` text,
	`custom_fields` text NOT NULL,
	FOREIGN KEY (`collection_id`) REFERENCES `collections`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`product_id`) REFERENCES `products`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`part_of_item_id`) REFERENCES `items`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`mounted_on_item_id`) REFERENCES `items`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`delivered_road_name_id`) REFERENCES `road_names`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`current_road_name_id`) REFERENCES `road_names`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`current_paint_scheme_id`) REFERENCES `reference_values`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`packaging_type_id`) REFERENCES `reference_values`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`location_id`) REFERENCES `locations`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`owner_member_id`) REFERENCES `members`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "items_category_check" CHECK("__new_items"."category" in ('locomotive', 'rolling_stock', 'structure', 'track', 'electronics', 'scenery', 'vehicle', 'figure', 'accessory')),
	CONSTRAINT "items_tracking_mode_check" CHECK("__new_items"."tracking_mode" in ('unit', 'lot')),
	CONSTRAINT "items_role_check" CHECK("__new_items"."role" in ('normal', 'pack')),
	CONSTRAINT "items_status_check" CHECK("__new_items"."status" in ('draft', 'wishlist', 'preordered', 'owned', 'sold', 'traded', 'given_away', 'lost', 'disposed')),
	CONSTRAINT "items_draft_source_check" CHECK("__new_items"."draft_source" in ('quick_add', 'mcp', 'import')),
	CONSTRAINT "items_eta_precision_check" CHECK("__new_items"."eta_precision" in ('day', 'month', 'quarter', 'year')),
	CONSTRAINT "items_is_weathered_check" CHECK("__new_items"."is_weathered" in (0, 1)),
	CONSTRAINT "items_acquisition_type_check" CHECK("__new_items"."acquisition_type" in ('purchase', 'gift', 'trade', 'inherited', 'built', 'found', 'unknown')),
	CONSTRAINT "items_acquired_precision_check" CHECK("__new_items"."acquired_precision" in ('day', 'month', 'quarter', 'year')),
	CONSTRAINT "items_cost_status_check" CHECK("__new_items"."cost_status" in ('paid', 'gift', 'free', 'unknown', 'estimated')),
	CONSTRAINT "items_for_sale_check" CHECK("__new_items"."for_sale" in (0, 1)),
	CONSTRAINT "items_custom_fields_check" CHECK(json_valid("__new_items"."custom_fields")),
	CONSTRAINT "items_pack_is_unit_check" CHECK("__new_items"."role" <> 'pack' or "__new_items"."tracking_mode" = 'unit'),
	CONSTRAINT "items_draft_has_source_check" CHECK(("__new_items"."status" = 'draft') = ("__new_items"."draft_source" is not null)),
	CONSTRAINT "items_condition_grade_check" CHECK("__new_items"."condition_grade" between 1 and 10),
	CONSTRAINT "items_box_condition_grade_check" CHECK("__new_items"."box_condition_grade" between 1 and 10),
	CONSTRAINT "items_cost_weight_check" CHECK("__new_items"."cost_weight" >= 0),
	CONSTRAINT "items_not_own_pack_check" CHECK("__new_items"."part_of_item_id" <> "__new_items"."id"),
	CONSTRAINT "items_not_mounted_on_self_check" CHECK("__new_items"."mounted_on_item_id" <> "__new_items"."id"),
	CONSTRAINT "items_wishlist_max_price_minor_currency_check" CHECK(("__new_items"."wishlist_max_price_minor" is null) = ("__new_items"."wishlist_currency" is null)),
	CONSTRAINT "items_estimated_cost_minor_currency_check" CHECK(("__new_items"."estimated_cost_minor" is null) = ("__new_items"."estimated_cost_currency" is null)),
	CONSTRAINT "items_price_paid_minor_currency_check" CHECK(("__new_items"."price_paid_minor" is null) = ("__new_items"."price_paid_currency" is null)),
	CONSTRAINT "items_asking_price_minor_currency_check" CHECK(("__new_items"."asking_price_minor" is null) = ("__new_items"."asking_currency" is null))
);
--> statement-breakpoint
INSERT INTO `__new_items`("id", "collection_id", "created_at", "updated_at", "created_by", "version", "deleted_at", "category", "product_id", "name", "tracking_mode", "role", "part_of_item_id", "cost_weight", "mounted_on_item_id", "status", "status_changed_at", "draft_source", "eta_on", "eta_precision", "wishlist_max_price_minor", "wishlist_currency", "wishlist_priority", "delivered_road_name_id", "delivered_road_number", "delivered_reporting_mark", "delivered_road_number_norm", "current_road_name_id", "current_road_number", "current_reporting_mark", "current_road_number_norm", "current_paint_scheme_id", "is_weathered", "condition_grade", "condition_note", "packaging_type_id", "box_condition_grade", "location_id", "owner_member_id", "serial_number", "box_barcode", "acquisition_type", "acquired_on", "acquired_precision", "cost_status", "price_paid_minor", "price_paid_currency", "estimated_cost_minor", "estimated_cost_currency", "for_sale", "asking_price_minor", "asking_currency", "notes", "custom_fields") SELECT "id", "collection_id", "created_at", "updated_at", "created_by", "version", "deleted_at", "category", "product_id", "name", "tracking_mode", "role", "part_of_item_id", "cost_weight", "mounted_on_item_id", "status", "status_changed_at", "draft_source", "eta_on", "eta_precision", "wishlist_max_price_minor", "wishlist_currency", "wishlist_priority", "delivered_road_name_id", "delivered_road_number", "delivered_reporting_mark", "delivered_road_number_norm", "current_road_name_id", "current_road_number", "current_reporting_mark", "current_road_number_norm", "current_paint_scheme_id", "is_weathered", "condition_grade", "condition_note", "packaging_type_id", "box_condition_grade", "location_id", "owner_member_id", "serial_number", "box_barcode", "acquisition_type", "acquired_on", "acquired_precision", "cost_status", "price_paid_minor", "price_paid_currency", "estimated_cost_minor", "estimated_cost_currency", "for_sale", "asking_price_minor", "asking_currency", "notes", "custom_fields" FROM `items`;--> statement-breakpoint
DROP TABLE `items`;--> statement-breakpoint
ALTER TABLE `__new_items` RENAME TO `items`;--> statement-breakpoint
CREATE INDEX `items_status_idx` ON `items` (`collection_id`,`status`,`category`);--> statement-breakpoint
CREATE INDEX `items_current_number_idx` ON `items` (`collection_id`,`current_road_number_norm`);--> statement-breakpoint
CREATE INDEX `items_delivered_number_idx` ON `items` (`collection_id`,`delivered_road_number_norm`);--> statement-breakpoint
CREATE INDEX `items_product_idx` ON `items` (`product_id`);--> statement-breakpoint
CREATE INDEX `items_part_of_idx` ON `items` (`part_of_item_id`);--> statement-breakpoint
CREATE INDEX `items_mounted_on_idx` ON `items` (`mounted_on_item_id`);--> statement-breakpoint
CREATE INDEX `items_location_idx` ON `items` (`location_id`);--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
-- Scenery, vehicles and figures used to be part of accessory, so a maker you tagged for
-- accessories is offered for them too (the item form's maker list follows these tags).
-- Untouched seed entries are left to the seed, which sets their tags from
-- seed-data/manufacturers.csv on the next start. One statement per new category.
UPDATE `manufacturers`
SET `categories` = json_insert(`categories`, '$[#]', 'scenery'),
	`version` = `version` + 1,
	`updated_at` = CAST(strftime('%s', 'now') AS INTEGER) * 1000
WHERE `categories` IS NOT NULL
	AND (`origin` <> 'seed' OR `user_modified` = 1)
	AND EXISTS (SELECT 1 FROM json_each(`manufacturers`.`categories`) WHERE `value` = 'accessory')
	AND NOT EXISTS (SELECT 1 FROM json_each(`manufacturers`.`categories`) WHERE `value` = 'scenery');
--> statement-breakpoint
UPDATE `manufacturers`
SET `categories` = json_insert(`categories`, '$[#]', 'vehicle'),
	`version` = `version` + 1,
	`updated_at` = CAST(strftime('%s', 'now') AS INTEGER) * 1000
WHERE `categories` IS NOT NULL
	AND (`origin` <> 'seed' OR `user_modified` = 1)
	AND EXISTS (SELECT 1 FROM json_each(`manufacturers`.`categories`) WHERE `value` = 'accessory')
	AND NOT EXISTS (SELECT 1 FROM json_each(`manufacturers`.`categories`) WHERE `value` = 'vehicle');
--> statement-breakpoint
UPDATE `manufacturers`
SET `categories` = json_insert(`categories`, '$[#]', 'figure'),
	`version` = `version` + 1,
	`updated_at` = CAST(strftime('%s', 'now') AS INTEGER) * 1000
WHERE `categories` IS NOT NULL
	AND (`origin` <> 'seed' OR `user_modified` = 1)
	AND EXISTS (SELECT 1 FROM json_each(`manufacturers`.`categories`) WHERE `value` = 'accessory')
	AND NOT EXISTS (SELECT 1 FROM json_each(`manufacturers`.`categories`) WHERE `value` = 'figure');
