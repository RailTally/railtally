CREATE TABLE `api_tokens` (
	`id` text PRIMARY KEY NOT NULL,
	`collection_id` text NOT NULL,
	`user_id` text NOT NULL,
	`name` text NOT NULL,
	`token_prefix` text NOT NULL,
	`token_hash` text NOT NULL,
	`scopes` text NOT NULL,
	`last_used_at` integer,
	`expires_at` integer,
	`revoked_at` integer,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`collection_id`) REFERENCES `collections`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "api_tokens_scopes_check" CHECK(json_valid("api_tokens"."scopes"))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `api_tokens_tokenHash_unique` ON `api_tokens` (`token_hash`);--> statement-breakpoint
CREATE INDEX `api_tokens_collection_idx` ON `api_tokens` (`collection_id`);--> statement-breakpoint
CREATE TABLE `collections` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`kind` text DEFAULT 'personal' NOT NULL,
	`base_currency` text NOT NULL,
	`units` text DEFAULT 'imperial' NOT NULL,
	`timezone` text DEFAULT 'UTC' NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`created_by` text,
	`version` integer DEFAULT 1 NOT NULL,
	`deleted_at` integer,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "collections_kind_check" CHECK("collections"."kind" in ('personal', 'club', 'museum')),
	CONSTRAINT "collections_units_check" CHECK("collections"."units" in ('imperial', 'metric'))
);
--> statement-breakpoint
CREATE TABLE `members` (
	`id` text PRIMARY KEY NOT NULL,
	`collection_id` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`created_by` text,
	`version` integer DEFAULT 1 NOT NULL,
	`deleted_at` integer,
	`name` text NOT NULL,
	`user_id` text,
	`contact_note` text,
	FOREIGN KEY (`collection_id`) REFERENCES `collections`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `members_collection_idx` ON `members` (`collection_id`);--> statement-breakpoint
CREATE TABLE `memberships` (
	`id` text PRIMARY KEY NOT NULL,
	`collection_id` text NOT NULL,
	`user_id` text NOT NULL,
	`role` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`collection_id`) REFERENCES `collections`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "memberships_role_check" CHECK("memberships"."role" in ('owner', 'editor', 'viewer'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `memberships_uq` ON `memberships` (`collection_id`,`user_id`);--> statement-breakpoint
CREATE TABLE `settings` (
	`id` text PRIMARY KEY NOT NULL,
	`collection_id` text,
	`key` text NOT NULL,
	`value` text NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`collection_id`) REFERENCES `collections`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "settings_value_check" CHECK(json_valid("settings"."value"))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `settings_collection_key_uq` ON `settings` (`collection_id`,`key`) WHERE "settings"."collection_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX `settings_install_key_uq` ON `settings` (`key`) WHERE "settings"."collection_id" is null;--> statement-breakpoint
CREATE TABLE `user_identities` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`provider` text NOT NULL,
	`issuer` text DEFAULT '' NOT NULL,
	`subject` text NOT NULL,
	`password_hash` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "user_identities_provider_check" CHECK("user_identities"."provider" in ('local', 'oidc', 'trusted_header'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `user_identities_subject_uq` ON `user_identities` (`provider`,`issuer`,`subject`);--> statement-breakpoint
CREATE INDEX `user_identities_user_idx` ON `user_identities` (`user_id`);--> statement-breakpoint
CREATE TABLE `users` (
	`id` text PRIMARY KEY NOT NULL,
	`display_name` text NOT NULL,
	`email` text,
	`is_instance_admin` integer DEFAULT false NOT NULL,
	`last_login_at` integer,
	`disabled_at` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	CONSTRAINT "users_is_instance_admin_check" CHECK("users"."is_instance_admin" in (0, 1))
);
--> statement-breakpoint
CREATE TABLE `locations` (
	`id` text PRIMARY KEY NOT NULL,
	`collection_id` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`created_by` text,
	`version` integer DEFAULT 1 NOT NULL,
	`deleted_at` integer,
	`global_key` text,
	`name` text NOT NULL,
	`name_norm` text NOT NULL,
	`aliases` text NOT NULL,
	`hidden` integer DEFAULT false NOT NULL,
	`origin` text DEFAULT 'user' NOT NULL,
	`user_modified` integer DEFAULT false NOT NULL,
	`merged_into_id` text,
	`scale_ids` text,
	`sort_order` integer,
	`notes` text,
	`parent_id` text,
	`kind` text NOT NULL,
	`is_physical` integer DEFAULT true NOT NULL,
	FOREIGN KEY (`collection_id`) REFERENCES `collections`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`parent_id`) REFERENCES `locations`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`merged_into_id`) REFERENCES `locations`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "locations_aliases_check" CHECK(json_valid("locations"."aliases")),
	CONSTRAINT "locations_hidden_check" CHECK("locations"."hidden" in (0, 1)),
	CONSTRAINT "locations_origin_check" CHECK("locations"."origin" in ('seed', 'user', 'community')),
	CONSTRAINT "locations_user_modified_check" CHECK("locations"."user_modified" in (0, 1)),
	CONSTRAINT "locations_scale_ids_check" CHECK(json_valid("locations"."scale_ids")),
	CONSTRAINT "locations_kind_check" CHECK("locations"."kind" in ('room', 'storage', 'container', 'slot', 'layout', 'club', 'loaned_out', 'away_for_service', 'other')),
	CONSTRAINT "locations_is_physical_check" CHECK("locations"."is_physical" in (0, 1))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `locations_global_key_uq` ON `locations` (`collection_id`,`global_key`) WHERE "locations"."global_key" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX `locations_name_uq` ON `locations` (`collection_id`,`parent_id`,`name_norm`) WHERE "locations"."deleted_at" is null and "locations"."merged_into_id" is null;--> statement-breakpoint
CREATE INDEX `locations_merged_into_idx` ON `locations` (`merged_into_id`);--> statement-breakpoint
CREATE INDEX `locations_parent_idx` ON `locations` (`parent_id`);--> statement-breakpoint
CREATE TABLE `manufacturers` (
	`id` text PRIMARY KEY NOT NULL,
	`collection_id` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`created_by` text,
	`version` integer DEFAULT 1 NOT NULL,
	`deleted_at` integer,
	`global_key` text,
	`name` text NOT NULL,
	`name_norm` text NOT NULL,
	`aliases` text NOT NULL,
	`hidden` integer DEFAULT false NOT NULL,
	`origin` text DEFAULT 'user' NOT NULL,
	`user_modified` integer DEFAULT false NOT NULL,
	`merged_into_id` text,
	`scale_ids` text,
	`sort_order` integer,
	`notes` text,
	`website` text,
	`country` text,
	`active_from_year` integer,
	`active_to_year` integer,
	`catalog_number_hint` text,
	FOREIGN KEY (`collection_id`) REFERENCES `collections`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`merged_into_id`) REFERENCES `manufacturers`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "manufacturers_aliases_check" CHECK(json_valid("manufacturers"."aliases")),
	CONSTRAINT "manufacturers_hidden_check" CHECK("manufacturers"."hidden" in (0, 1)),
	CONSTRAINT "manufacturers_origin_check" CHECK("manufacturers"."origin" in ('seed', 'user', 'community')),
	CONSTRAINT "manufacturers_user_modified_check" CHECK("manufacturers"."user_modified" in (0, 1)),
	CONSTRAINT "manufacturers_scale_ids_check" CHECK(json_valid("manufacturers"."scale_ids"))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `manufacturers_global_key_uq` ON `manufacturers` (`collection_id`,`global_key`) WHERE "manufacturers"."global_key" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX `manufacturers_name_uq` ON `manufacturers` (`collection_id`,`name_norm`) WHERE "manufacturers"."deleted_at" is null and "manufacturers"."merged_into_id" is null;--> statement-breakpoint
CREATE INDEX `manufacturers_merged_into_idx` ON `manufacturers` (`merged_into_id`);--> statement-breakpoint
CREATE TABLE `product_lines` (
	`id` text PRIMARY KEY NOT NULL,
	`collection_id` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`created_by` text,
	`version` integer DEFAULT 1 NOT NULL,
	`deleted_at` integer,
	`global_key` text,
	`name` text NOT NULL,
	`name_norm` text NOT NULL,
	`aliases` text NOT NULL,
	`hidden` integer DEFAULT false NOT NULL,
	`origin` text DEFAULT 'user' NOT NULL,
	`user_modified` integer DEFAULT false NOT NULL,
	`merged_into_id` text,
	`scale_ids` text,
	`sort_order` integer,
	`notes` text,
	`manufacturer_id` text NOT NULL,
	FOREIGN KEY (`collection_id`) REFERENCES `collections`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`manufacturer_id`) REFERENCES `manufacturers`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`merged_into_id`) REFERENCES `product_lines`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "product_lines_aliases_check" CHECK(json_valid("product_lines"."aliases")),
	CONSTRAINT "product_lines_hidden_check" CHECK("product_lines"."hidden" in (0, 1)),
	CONSTRAINT "product_lines_origin_check" CHECK("product_lines"."origin" in ('seed', 'user', 'community')),
	CONSTRAINT "product_lines_user_modified_check" CHECK("product_lines"."user_modified" in (0, 1)),
	CONSTRAINT "product_lines_scale_ids_check" CHECK(json_valid("product_lines"."scale_ids"))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `product_lines_global_key_uq` ON `product_lines` (`collection_id`,`global_key`) WHERE "product_lines"."global_key" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX `product_lines_name_uq` ON `product_lines` (`manufacturer_id`,`name_norm`) WHERE "product_lines"."deleted_at" is null and "product_lines"."merged_into_id" is null;--> statement-breakpoint
CREATE INDEX `product_lines_merged_into_idx` ON `product_lines` (`merged_into_id`);--> statement-breakpoint
CREATE TABLE `reference_values` (
	`id` text PRIMARY KEY NOT NULL,
	`collection_id` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`created_by` text,
	`version` integer DEFAULT 1 NOT NULL,
	`deleted_at` integer,
	`global_key` text,
	`name` text NOT NULL,
	`name_norm` text NOT NULL,
	`aliases` text NOT NULL,
	`hidden` integer DEFAULT false NOT NULL,
	`origin` text DEFAULT 'user' NOT NULL,
	`user_modified` integer DEFAULT false NOT NULL,
	`merged_into_id` text,
	`scale_ids` text,
	`sort_order` integer,
	`notes` text,
	`list_key` text NOT NULL,
	`code` text,
	`manufacturer_id` text,
	`parent_id` text,
	`attributes` text NOT NULL,
	FOREIGN KEY (`collection_id`) REFERENCES `collections`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`manufacturer_id`) REFERENCES `manufacturers`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`parent_id`) REFERENCES `reference_values`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`merged_into_id`) REFERENCES `reference_values`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "reference_values_aliases_check" CHECK(json_valid("reference_values"."aliases")),
	CONSTRAINT "reference_values_hidden_check" CHECK("reference_values"."hidden" in (0, 1)),
	CONSTRAINT "reference_values_origin_check" CHECK("reference_values"."origin" in ('seed', 'user', 'community')),
	CONSTRAINT "reference_values_user_modified_check" CHECK("reference_values"."user_modified" in (0, 1)),
	CONSTRAINT "reference_values_scale_ids_check" CHECK(json_valid("reference_values"."scale_ids")),
	CONSTRAINT "reference_values_list_key_check" CHECK("reference_values"."list_key" in ('car_type', 'prototype_model', 'coupler_type', 'wheel_type', 'axle_length', 'decoder_model', 'track_system', 'paint_scheme', 'packaging_type', 'electronics_role', 'expense_category', 'tag')),
	CONSTRAINT "reference_values_attributes_check" CHECK(json_valid("reference_values"."attributes"))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `reference_values_global_key_uq` ON `reference_values` (`collection_id`,`global_key`) WHERE "reference_values"."global_key" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX `reference_values_name_uq` ON `reference_values` (`collection_id`,`list_key`,`name_norm`) WHERE "reference_values"."deleted_at" is null and "reference_values"."merged_into_id" is null;--> statement-breakpoint
CREATE INDEX `reference_values_merged_into_idx` ON `reference_values` (`merged_into_id`);--> statement-breakpoint
CREATE INDEX `reference_values_list_idx` ON `reference_values` (`collection_id`,`list_key`);--> statement-breakpoint
CREATE TABLE `retailers` (
	`id` text PRIMARY KEY NOT NULL,
	`collection_id` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`created_by` text,
	`version` integer DEFAULT 1 NOT NULL,
	`deleted_at` integer,
	`global_key` text,
	`name` text NOT NULL,
	`name_norm` text NOT NULL,
	`aliases` text NOT NULL,
	`hidden` integer DEFAULT false NOT NULL,
	`origin` text DEFAULT 'user' NOT NULL,
	`user_modified` integer DEFAULT false NOT NULL,
	`merged_into_id` text,
	`scale_ids` text,
	`sort_order` integer,
	`notes` text,
	`kind` text NOT NULL,
	`website` text,
	`default_currency` text,
	`default_deposit_bp` integer,
	`default_fee_bp` integer,
	FOREIGN KEY (`collection_id`) REFERENCES `collections`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`merged_into_id`) REFERENCES `retailers`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "retailers_aliases_check" CHECK(json_valid("retailers"."aliases")),
	CONSTRAINT "retailers_hidden_check" CHECK("retailers"."hidden" in (0, 1)),
	CONSTRAINT "retailers_origin_check" CHECK("retailers"."origin" in ('seed', 'user', 'community')),
	CONSTRAINT "retailers_user_modified_check" CHECK("retailers"."user_modified" in (0, 1)),
	CONSTRAINT "retailers_scale_ids_check" CHECK(json_valid("retailers"."scale_ids")),
	CONSTRAINT "retailers_kind_check" CHECK("retailers"."kind" in ('store', 'online', 'show_vendor', 'private_party', 'manufacturer_direct', 'auction', 'marketplace')),
	CONSTRAINT "retailers_bp_range_check" CHECK(coalesce("retailers"."default_deposit_bp", 0) between 0 and 10000 and coalesce("retailers"."default_fee_bp", 0) between 0 and 10000)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `retailers_global_key_uq` ON `retailers` (`collection_id`,`global_key`) WHERE "retailers"."global_key" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX `retailers_name_uq` ON `retailers` (`collection_id`,`name_norm`) WHERE "retailers"."deleted_at" is null and "retailers"."merged_into_id" is null;--> statement-breakpoint
CREATE INDEX `retailers_merged_into_idx` ON `retailers` (`merged_into_id`);--> statement-breakpoint
CREATE TABLE `road_name_successions` (
	`id` text PRIMARY KEY NOT NULL,
	`collection_id` text NOT NULL,
	`predecessor_id` text NOT NULL,
	`successor_id` text NOT NULL,
	`year` integer,
	`kind` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`collection_id`) REFERENCES `collections`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`predecessor_id`) REFERENCES `road_names`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`successor_id`) REFERENCES `road_names`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "road_name_successions_kind_check" CHECK("road_name_successions"."kind" in ('merger', 'acquisition', 'rename')),
	CONSTRAINT "road_name_successions_not_self_check" CHECK("road_name_successions"."predecessor_id" <> "road_name_successions"."successor_id")
);
--> statement-breakpoint
CREATE UNIQUE INDEX `road_name_successions_uq` ON `road_name_successions` (`predecessor_id`,`successor_id`);--> statement-breakpoint
CREATE INDEX `road_name_successions_successor_idx` ON `road_name_successions` (`successor_id`);--> statement-breakpoint
CREATE TABLE `road_names` (
	`id` text PRIMARY KEY NOT NULL,
	`collection_id` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`created_by` text,
	`version` integer DEFAULT 1 NOT NULL,
	`deleted_at` integer,
	`global_key` text,
	`name` text NOT NULL,
	`name_norm` text NOT NULL,
	`aliases` text NOT NULL,
	`hidden` integer DEFAULT false NOT NULL,
	`origin` text DEFAULT 'user' NOT NULL,
	`user_modified` integer DEFAULT false NOT NULL,
	`merged_into_id` text,
	`scale_ids` text,
	`sort_order` integer,
	`notes` text,
	`reporting_mark` text,
	`kind` text NOT NULL,
	`is_fictional` integer DEFAULT false NOT NULL,
	`share_with_community` integer DEFAULT true NOT NULL,
	`country` text,
	`active_from_year` integer,
	`active_to_year` integer,
	FOREIGN KEY (`collection_id`) REFERENCES `collections`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`merged_into_id`) REFERENCES `road_names`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "road_names_aliases_check" CHECK(json_valid("road_names"."aliases")),
	CONSTRAINT "road_names_hidden_check" CHECK("road_names"."hidden" in (0, 1)),
	CONSTRAINT "road_names_origin_check" CHECK("road_names"."origin" in ('seed', 'user', 'community')),
	CONSTRAINT "road_names_user_modified_check" CHECK("road_names"."user_modified" in (0, 1)),
	CONSTRAINT "road_names_scale_ids_check" CHECK(json_valid("road_names"."scale_ids")),
	CONSTRAINT "road_names_kind_check" CHECK("road_names"."kind" in ('class1', 'regional', 'shortline', 'private_owner', 'fictional')),
	CONSTRAINT "road_names_is_fictional_check" CHECK("road_names"."is_fictional" in (0, 1)),
	CONSTRAINT "road_names_share_with_community_check" CHECK("road_names"."share_with_community" in (0, 1))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `road_names_global_key_uq` ON `road_names` (`collection_id`,`global_key`) WHERE "road_names"."global_key" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX `road_names_name_uq` ON `road_names` (`collection_id`,`name_norm`) WHERE "road_names"."deleted_at" is null and "road_names"."merged_into_id" is null;--> statement-breakpoint
CREATE INDEX `road_names_merged_into_idx` ON `road_names` (`merged_into_id`);--> statement-breakpoint
CREATE INDEX `road_names_mark_idx` ON `road_names` (`collection_id`,`reporting_mark`);--> statement-breakpoint
CREATE TABLE `scales` (
	`id` text PRIMARY KEY NOT NULL,
	`collection_id` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`created_by` text,
	`version` integer DEFAULT 1 NOT NULL,
	`deleted_at` integer,
	`global_key` text,
	`name` text NOT NULL,
	`name_norm` text NOT NULL,
	`aliases` text NOT NULL,
	`hidden` integer DEFAULT false NOT NULL,
	`origin` text DEFAULT 'user' NOT NULL,
	`user_modified` integer DEFAULT false NOT NULL,
	`merged_into_id` text,
	`scale_ids` text,
	`sort_order` integer,
	`notes` text,
	`ratio` integer NOT NULL,
	`gauge_mm` real NOT NULL,
	`track_gauge_kind` text DEFAULT 'standard' NOT NULL,
	`region_note` text,
	FOREIGN KEY (`collection_id`) REFERENCES `collections`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`merged_into_id`) REFERENCES `scales`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "scales_aliases_check" CHECK(json_valid("scales"."aliases")),
	CONSTRAINT "scales_hidden_check" CHECK("scales"."hidden" in (0, 1)),
	CONSTRAINT "scales_origin_check" CHECK("scales"."origin" in ('seed', 'user', 'community')),
	CONSTRAINT "scales_user_modified_check" CHECK("scales"."user_modified" in (0, 1)),
	CONSTRAINT "scales_scale_ids_check" CHECK(json_valid("scales"."scale_ids")),
	CONSTRAINT "scales_track_gauge_kind_check" CHECK("scales"."track_gauge_kind" in ('standard', 'narrow', 'broad')),
	CONSTRAINT "scales_ratio_check" CHECK("scales"."ratio" > 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `scales_global_key_uq` ON `scales` (`collection_id`,`global_key`) WHERE "scales"."global_key" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX `scales_name_uq` ON `scales` (`collection_id`,`name_norm`) WHERE "scales"."deleted_at" is null and "scales"."merged_into_id" is null;--> statement-breakpoint
CREATE INDEX `scales_merged_into_idx` ON `scales` (`merged_into_id`);--> statement-breakpoint
CREATE TABLE `product_contents` (
	`id` text PRIMARY KEY NOT NULL,
	`collection_id` text NOT NULL,
	`parent_product_id` text NOT NULL,
	`child_product_id` text NOT NULL,
	`quantity` integer DEFAULT 1 NOT NULL,
	`position` integer DEFAULT 0 NOT NULL,
	FOREIGN KEY (`collection_id`) REFERENCES `collections`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`parent_product_id`) REFERENCES `products`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`child_product_id`) REFERENCES `products`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "product_contents_not_self_check" CHECK("product_contents"."parent_product_id" <> "product_contents"."child_product_id"),
	CONSTRAINT "product_contents_quantity_check" CHECK("product_contents"."quantity" >= 1)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `product_contents_uq` ON `product_contents` (`parent_product_id`,`child_product_id`);--> statement-breakpoint
CREATE INDEX `product_contents_child_idx` ON `product_contents` (`child_product_id`);--> statement-breakpoint
CREATE TABLE `product_identifiers` (
	`id` text PRIMARY KEY NOT NULL,
	`collection_id` text NOT NULL,
	`product_id` text NOT NULL,
	`kind` text NOT NULL,
	`value` text NOT NULL,
	`value_norm` text NOT NULL,
	`retailer_id` text,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`collection_id`) REFERENCES `collections`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`product_id`) REFERENCES `products`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`retailer_id`) REFERENCES `retailers`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "product_identifiers_kind_check" CHECK("product_identifiers"."kind" in ('upc', 'ean', 'jan', 'mfr_sku', 'retailer_sku'))
);
--> statement-breakpoint
CREATE INDEX `product_identifiers_value_idx` ON `product_identifiers` (`collection_id`,`value_norm`);--> statement-breakpoint
CREATE INDEX `product_identifiers_product_idx` ON `product_identifiers` (`product_id`);--> statement-breakpoint
CREATE TABLE `products` (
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
	`factory_road_name_id` text,
	`factory_road_number` text,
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
	`local_overrides` text NOT NULL,
	FOREIGN KEY (`collection_id`) REFERENCES `collections`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`manufacturer_id`) REFERENCES `manufacturers`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`product_line_id`) REFERENCES `product_lines`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`scale_id`) REFERENCES `scales`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`prototype_model_id`) REFERENCES `reference_values`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`car_type_id`) REFERENCES `reference_values`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`factory_road_name_id`) REFERENCES `road_names`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`factory_paint_scheme_id`) REFERENCES `reference_values`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "products_category_check" CHECK("products"."category" in ('locomotive', 'rolling_stock', 'structure', 'track', 'electronics', 'accessory')),
	CONSTRAINT "products_release_precision_check" CHECK("products"."release_precision" in ('day', 'month', 'quarter', 'year')),
	CONSTRAINT "products_is_kit_check" CHECK("products"."is_kit" in (0, 1)),
	CONSTRAINT "products_attributes_check" CHECK(json_valid("products"."attributes")),
	CONSTRAINT "products_source_check" CHECK("products"."source" in ('local', 'community')),
	CONSTRAINT "products_local_overrides_check" CHECK(json_valid("products"."local_overrides")),
	CONSTRAINT "products_msrp_minor_currency_check" CHECK(("products"."msrp_minor" is null) = ("products"."msrp_currency" is null)),
	CONSTRAINT "products_pieces_per_pack_check" CHECK("products"."pieces_per_pack" >= 1)
);
--> statement-breakpoint
CREATE INDEX `products_catalog_idx` ON `products` (`collection_id`,`manufacturer_id`,`catalog_number_norm`);--> statement-breakpoint
CREATE INDEX `products_road_number_idx` ON `products` (`collection_id`,`factory_road_number_norm`);--> statement-breakpoint
CREATE INDEX `products_community_idx` ON `products` (`collection_id`,`community_id`);--> statement-breakpoint
CREATE TABLE `series` (
	`id` text PRIMARY KEY NOT NULL,
	`collection_id` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`created_by` text,
	`version` integer DEFAULT 1 NOT NULL,
	`deleted_at` integer,
	`global_key` text,
	`name` text NOT NULL,
	`name_norm` text NOT NULL,
	`aliases` text NOT NULL,
	`hidden` integer DEFAULT false NOT NULL,
	`origin` text DEFAULT 'user' NOT NULL,
	`user_modified` integer DEFAULT false NOT NULL,
	`merged_into_id` text,
	`scale_ids` text,
	`sort_order` integer,
	`notes` text,
	`manufacturer_id` text,
	`description` text,
	`community_id` text,
	FOREIGN KEY (`collection_id`) REFERENCES `collections`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`manufacturer_id`) REFERENCES `manufacturers`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`merged_into_id`) REFERENCES `series`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "series_aliases_check" CHECK(json_valid("series"."aliases")),
	CONSTRAINT "series_hidden_check" CHECK("series"."hidden" in (0, 1)),
	CONSTRAINT "series_origin_check" CHECK("series"."origin" in ('seed', 'user', 'community')),
	CONSTRAINT "series_user_modified_check" CHECK("series"."user_modified" in (0, 1)),
	CONSTRAINT "series_scale_ids_check" CHECK(json_valid("series"."scale_ids"))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `series_global_key_uq` ON `series` (`collection_id`,`global_key`) WHERE "series"."global_key" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX `series_name_uq` ON `series` (`collection_id`,`name_norm`) WHERE "series"."deleted_at" is null and "series"."merged_into_id" is null;--> statement-breakpoint
CREATE INDEX `series_merged_into_idx` ON `series` (`merged_into_id`);--> statement-breakpoint
CREATE TABLE `series_entries` (
	`id` text PRIMARY KEY NOT NULL,
	`collection_id` text NOT NULL,
	`series_id` text NOT NULL,
	`position` integer NOT NULL,
	`label` text NOT NULL,
	`product_id` text,
	FOREIGN KEY (`collection_id`) REFERENCES `collections`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`series_id`) REFERENCES `series`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`product_id`) REFERENCES `products`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `series_entries_series_idx` ON `series_entries` (`series_id`,`position`);--> statement-breakpoint
CREATE TABLE `item_electronics` (
	`item_id` text PRIMARY KEY NOT NULL,
	`role_id` text,
	`firmware_version` text,
	`firmware_checked_on` text,
	`hardware_revision` text,
	`warranty_until_on` text,
	FOREIGN KEY (`item_id`) REFERENCES `items`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`role_id`) REFERENCES `reference_values`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `item_equipment` (
	`item_id` text PRIMARY KEY NOT NULL,
	`car_type_id` text,
	`prototype_model_id` text,
	`length_scale_ft` real,
	`weight_g` real,
	`color` text,
	`built_label` text,
	`capacity` integer,
	`capacity_unit` text,
	`axle_count` integer,
	`coupler_type_id` text,
	`couplers_converted` integer DEFAULT false NOT NULL,
	`coupler_height_checked` integer DEFAULT false NOT NULL,
	`wheel_type_id` text,
	`wheel_diameter_in` integer,
	`axle_length_id` text,
	`resistor_wheels` integer DEFAULT false NOT NULL,
	`min_radius_mm` real,
	FOREIGN KEY (`item_id`) REFERENCES `items`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`car_type_id`) REFERENCES `reference_values`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`prototype_model_id`) REFERENCES `reference_values`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`coupler_type_id`) REFERENCES `reference_values`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`wheel_type_id`) REFERENCES `reference_values`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`axle_length_id`) REFERENCES `reference_values`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "item_equipment_capacity_unit_check" CHECK("item_equipment"."capacity_unit" in ('cuft', 'gal', 'lb', 'tons')),
	CONSTRAINT "item_equipment_couplers_converted_check" CHECK("item_equipment"."couplers_converted" in (0, 1)),
	CONSTRAINT "item_equipment_coupler_height_checked_check" CHECK("item_equipment"."coupler_height_checked" in (0, 1)),
	CONSTRAINT "item_equipment_resistor_wheels_check" CHECK("item_equipment"."resistor_wheels" in (0, 1))
);
--> statement-breakpoint
CREATE TABLE `item_events` (
	`id` text PRIMARY KEY NOT NULL,
	`collection_id` text NOT NULL,
	`item_id` text NOT NULL,
	`kind` text NOT NULL,
	`from_status` text,
	`to_status` text,
	`from_eta_on` text,
	`to_eta_on` text,
	`eta_precision` text,
	`occurred_at` integer NOT NULL,
	`effective_on` text,
	`reason` text,
	`actor_user_id` text,
	FOREIGN KEY (`collection_id`) REFERENCES `collections`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`item_id`) REFERENCES `items`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`actor_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "item_events_kind_check" CHECK("item_events"."kind" in ('status', 'eta')),
	CONSTRAINT "item_events_from_status_check" CHECK("item_events"."from_status" in ('draft', 'wishlist', 'preordered', 'owned', 'sold', 'traded', 'given_away', 'lost', 'disposed')),
	CONSTRAINT "item_events_to_status_check" CHECK("item_events"."to_status" in ('draft', 'wishlist', 'preordered', 'owned', 'sold', 'traded', 'given_away', 'lost', 'disposed')),
	CONSTRAINT "item_events_eta_precision_check" CHECK("item_events"."eta_precision" in ('day', 'month', 'quarter', 'year')),
	CONSTRAINT "item_events_status_has_to_check" CHECK("item_events"."kind" <> 'status' or "item_events"."to_status" is not null)
);
--> statement-breakpoint
CREATE INDEX `item_events_item_idx` ON `item_events` (`item_id`,`occurred_at`);--> statement-breakpoint
CREATE TABLE `item_locomotive` (
	`item_id` text PRIMARY KEY NOT NULL,
	`dcc_status` text,
	`decoder_model_id` text,
	`decoder_install` text,
	`short_address` integer,
	`long_address` integer,
	`consist_address` integer,
	`lighting` text NOT NULL,
	`function_labels` text NOT NULL,
	`drive_note` text,
	FOREIGN KEY (`item_id`) REFERENCES `items`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`decoder_model_id`) REFERENCES `reference_values`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "item_locomotive_dcc_status_check" CHECK("item_locomotive"."dcc_status" in ('dc_only', 'dcc_ready', 'dcc_installed', 'dcc_sound')),
	CONSTRAINT "item_locomotive_decoder_install_check" CHECK("item_locomotive"."decoder_install" in ('factory', 'drop_in', 'hardwired')),
	CONSTRAINT "item_locomotive_lighting_check" CHECK(json_valid("item_locomotive"."lighting")),
	CONSTRAINT "item_locomotive_function_labels_check" CHECK(json_valid("item_locomotive"."function_labels")),
	CONSTRAINT "item_locomotive_short_address_check" CHECK("item_locomotive"."short_address" between 1 and 127),
	CONSTRAINT "item_locomotive_long_address_check" CHECK("item_locomotive"."long_address" between 1 and 10239),
	CONSTRAINT "item_locomotive_consist_address_check" CHECK("item_locomotive"."consist_address" between 1 and 127)
);
--> statement-breakpoint
CREATE TABLE `item_structure` (
	`item_id` text PRIMARY KEY NOT NULL,
	`build_state` text,
	`construction` text,
	`parts_complete` text,
	`footprint_w_mm` real,
	`footprint_d_mm` real,
	`lighted` integer DEFAULT false NOT NULL,
	FOREIGN KEY (`item_id`) REFERENCES `items`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "item_structure_build_state_check" CHECK("item_structure"."build_state" in ('unbuilt', 'in_progress', 'built', 'installed')),
	CONSTRAINT "item_structure_construction_check" CHECK("item_structure"."construction" in ('kit', 'built_up', 'scratchbuilt', 'kitbash')),
	CONSTRAINT "item_structure_parts_complete_check" CHECK("item_structure"."parts_complete" in ('complete', 'incomplete', 'unknown')),
	CONSTRAINT "item_structure_lighted_check" CHECK("item_structure"."lighted" in (0, 1))
);
--> statement-breakpoint
CREATE TABLE `item_tags` (
	`item_id` text NOT NULL,
	`tag_id` text NOT NULL,
	PRIMARY KEY(`item_id`, `tag_id`),
	FOREIGN KEY (`item_id`) REFERENCES `items`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`tag_id`) REFERENCES `reference_values`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `item_tags_tag_idx` ON `item_tags` (`tag_id`);--> statement-breakpoint
CREATE TABLE `items` (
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
	`delivered_road_number_norm` text,
	`current_road_name_id` text,
	`current_road_number` text,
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
	`acquisition_type` text DEFAULT 'purchase' NOT NULL,
	`acquired_on` text,
	`acquired_precision` text,
	`cost_status` text DEFAULT 'unknown' NOT NULL,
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
	CONSTRAINT "items_category_check" CHECK("items"."category" in ('locomotive', 'rolling_stock', 'structure', 'track', 'electronics', 'accessory')),
	CONSTRAINT "items_tracking_mode_check" CHECK("items"."tracking_mode" in ('unit', 'lot')),
	CONSTRAINT "items_role_check" CHECK("items"."role" in ('normal', 'pack')),
	CONSTRAINT "items_status_check" CHECK("items"."status" in ('draft', 'wishlist', 'preordered', 'owned', 'sold', 'traded', 'given_away', 'lost', 'disposed')),
	CONSTRAINT "items_draft_source_check" CHECK("items"."draft_source" in ('quick_add', 'mcp', 'import')),
	CONSTRAINT "items_eta_precision_check" CHECK("items"."eta_precision" in ('day', 'month', 'quarter', 'year')),
	CONSTRAINT "items_is_weathered_check" CHECK("items"."is_weathered" in (0, 1)),
	CONSTRAINT "items_acquisition_type_check" CHECK("items"."acquisition_type" in ('purchase', 'gift', 'trade', 'inherited', 'built', 'found', 'unknown')),
	CONSTRAINT "items_acquired_precision_check" CHECK("items"."acquired_precision" in ('day', 'month', 'quarter', 'year')),
	CONSTRAINT "items_cost_status_check" CHECK("items"."cost_status" in ('paid', 'gift', 'free', 'unknown', 'estimated')),
	CONSTRAINT "items_for_sale_check" CHECK("items"."for_sale" in (0, 1)),
	CONSTRAINT "items_custom_fields_check" CHECK(json_valid("items"."custom_fields")),
	CONSTRAINT "items_pack_is_unit_check" CHECK("items"."role" <> 'pack' or "items"."tracking_mode" = 'unit'),
	CONSTRAINT "items_draft_has_source_check" CHECK(("items"."status" = 'draft') = ("items"."draft_source" is not null)),
	CONSTRAINT "items_condition_grade_check" CHECK("items"."condition_grade" between 1 and 10),
	CONSTRAINT "items_box_condition_grade_check" CHECK("items"."box_condition_grade" between 1 and 10),
	CONSTRAINT "items_cost_weight_check" CHECK("items"."cost_weight" >= 0),
	CONSTRAINT "items_not_own_pack_check" CHECK("items"."part_of_item_id" <> "items"."id"),
	CONSTRAINT "items_not_mounted_on_self_check" CHECK("items"."mounted_on_item_id" <> "items"."id"),
	CONSTRAINT "items_wishlist_max_price_minor_currency_check" CHECK(("items"."wishlist_max_price_minor" is null) = ("items"."wishlist_currency" is null)),
	CONSTRAINT "items_estimated_cost_minor_currency_check" CHECK(("items"."estimated_cost_minor" is null) = ("items"."estimated_cost_currency" is null)),
	CONSTRAINT "items_asking_price_minor_currency_check" CHECK(("items"."asking_price_minor" is null) = ("items"."asking_currency" is null))
);
--> statement-breakpoint
CREATE INDEX `items_status_idx` ON `items` (`collection_id`,`status`,`category`);--> statement-breakpoint
CREATE INDEX `items_current_number_idx` ON `items` (`collection_id`,`current_road_number_norm`);--> statement-breakpoint
CREATE INDEX `items_delivered_number_idx` ON `items` (`collection_id`,`delivered_road_number_norm`);--> statement-breakpoint
CREATE INDEX `items_product_idx` ON `items` (`product_id`);--> statement-breakpoint
CREATE INDEX `items_part_of_idx` ON `items` (`part_of_item_id`);--> statement-breakpoint
CREATE INDEX `items_mounted_on_idx` ON `items` (`mounted_on_item_id`);--> statement-breakpoint
CREATE INDEX `items_location_idx` ON `items` (`location_id`);--> statement-breakpoint
CREATE TABLE `modifications` (
	`id` text PRIMARY KEY NOT NULL,
	`collection_id` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`created_by` text,
	`version` integer DEFAULT 1 NOT NULL,
	`deleted_at` integer,
	`item_id` text NOT NULL,
	`kind` text NOT NULL,
	`performed_on` text,
	`performed_precision` text,
	`performed_by` text DEFAULT 'self' NOT NULL,
	`performed_by_member_id` text,
	`performed_by_name` text,
	`description` text,
	`changes` text NOT NULL,
	`cost_minor` integer,
	`cost_currency` text,
	`source_order_line_id` text,
	`group_id` text,
	FOREIGN KEY (`collection_id`) REFERENCES `collections`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`item_id`) REFERENCES `items`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`performed_by_member_id`) REFERENCES `members`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`source_order_line_id`) REFERENCES `order_lines`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "modifications_kind_check" CHECK("modifications"."kind" in ('weathering', 'repaint', 'reletter', 'renumber', 'custom_load', 'coupler_swap', 'wheel_swap', 'truck_swap', 'dcc_install', 'sound_install', 'lighting', 'detailing', 'kitbash', 'repair', 'maintenance', 'other')),
	CONSTRAINT "modifications_performed_precision_check" CHECK("modifications"."performed_precision" in ('day', 'month', 'quarter', 'year')),
	CONSTRAINT "modifications_performed_by_check" CHECK("modifications"."performed_by" in ('self', 'member', 'third_party')),
	CONSTRAINT "modifications_changes_check" CHECK(json_valid("modifications"."changes")),
	CONSTRAINT "modifications_cost_minor_currency_check" CHECK(("modifications"."cost_minor" is null) = ("modifications"."cost_currency" is null))
);
--> statement-breakpoint
CREATE INDEX `modifications_item_idx` ON `modifications` (`item_id`);--> statement-breakpoint
CREATE INDEX `modifications_group_idx` ON `modifications` (`group_id`);--> statement-breakpoint
CREATE INDEX `modifications_order_line_idx` ON `modifications` (`source_order_line_id`);--> statement-breakpoint
CREATE TABLE `track_movements` (
	`id` text PRIMARY KEY NOT NULL,
	`collection_id` text NOT NULL,
	`item_id` text NOT NULL,
	`occurred_on` text NOT NULL,
	`from_bucket` text,
	`to_bucket` text,
	`from_flag` text DEFAULT 'none' NOT NULL,
	`to_flag` text DEFAULT 'none' NOT NULL,
	`pieces` integer NOT NULL,
	`reason` text NOT NULL,
	`order_line_id` text,
	`group_id` text,
	`note` text,
	`created_at` integer NOT NULL,
	`created_by` text,
	FOREIGN KEY (`collection_id`) REFERENCES `collections`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`item_id`) REFERENCES `items`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`order_line_id`) REFERENCES `order_lines`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "track_movements_from_bucket_check" CHECK("track_movements"."from_bucket" in ('sealed', 'used_pack', 'loose', 'on_layout')),
	CONSTRAINT "track_movements_to_bucket_check" CHECK("track_movements"."to_bucket" in ('sealed', 'used_pack', 'loose', 'on_layout')),
	CONSTRAINT "track_movements_from_flag_check" CHECK("track_movements"."from_flag" in ('none', 'for_sale', 'set_aside')),
	CONSTRAINT "track_movements_to_flag_check" CHECK("track_movements"."to_flag" in ('none', 'for_sale', 'set_aside')),
	CONSTRAINT "track_movements_reason_check" CHECK("track_movements"."reason" in ('purchase', 'open_pack', 'install', 'remove', 'sell', 'flag', 'unflag', 'damage', 'count_correction', 'import')),
	CONSTRAINT "track_movements_has_bucket_check" CHECK("track_movements"."from_bucket" is not null or "track_movements"."to_bucket" is not null),
	CONSTRAINT "track_movements_pieces_check" CHECK("track_movements"."pieces" > 0)
);
--> statement-breakpoint
CREATE INDEX `track_movements_item_idx` ON `track_movements` (`item_id`,`occurred_on`);--> statement-breakpoint
CREATE TABLE `exchange_rates` (
	`id` text PRIMARY KEY NOT NULL,
	`on_date` text NOT NULL,
	`from_currency` text NOT NULL,
	`to_currency` text NOT NULL,
	`rate` real NOT NULL,
	`source` text DEFAULT 'manual' NOT NULL,
	`created_at` integer NOT NULL,
	CONSTRAINT "exchange_rates_source_check" CHECK("exchange_rates"."source" in ('manual', 'import')),
	CONSTRAINT "exchange_rates_rate_check" CHECK("exchange_rates"."rate" > 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `exchange_rates_uq` ON `exchange_rates` (`on_date`,`from_currency`,`to_currency`);--> statement-breakpoint
CREATE TABLE `order_lines` (
	`id` text PRIMARY KEY NOT NULL,
	`collection_id` text NOT NULL,
	`order_id` text NOT NULL,
	`line_no` integer NOT NULL,
	`kind` text NOT NULL,
	`item_id` text,
	`product_id` text,
	`expense_category_id` text,
	`description` text,
	`quantity` integer DEFAULT 1 NOT NULL,
	`unit_price_minor` integer DEFAULT 0 NOT NULL,
	`line_total_minor` integer DEFAULT 0 NOT NULL,
	`alloc_shipping_minor` integer DEFAULT 0 NOT NULL,
	`alloc_tax_minor` integer DEFAULT 0 NOT NULL,
	`alloc_fees_minor` integer DEFAULT 0 NOT NULL,
	`alloc_discount_minor` integer DEFAULT 0 NOT NULL,
	`alloc_shipping_cost_minor` integer DEFAULT 0 NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`collection_id`) REFERENCES `collections`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`order_id`) REFERENCES `orders`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`item_id`) REFERENCES `items`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`product_id`) REFERENCES `products`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`expense_category_id`) REFERENCES `reference_values`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "order_lines_kind_check" CHECK("order_lines"."kind" in ('item', 'parts', 'expense')),
	CONSTRAINT "order_lines_item_line_has_item_check" CHECK("order_lines"."kind" <> 'item' or "order_lines"."item_id" is not null),
	CONSTRAINT "order_lines_quantity_check" CHECK("order_lines"."quantity" >= 1)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `order_lines_order_line_no_uq` ON `order_lines` (`order_id`,`line_no`);--> statement-breakpoint
CREATE INDEX `order_lines_item_idx` ON `order_lines` (`item_id`);--> statement-breakpoint
CREATE TABLE `orders` (
	`id` text PRIMARY KEY NOT NULL,
	`collection_id` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`created_by` text,
	`version` integer DEFAULT 1 NOT NULL,
	`deleted_at` integer,
	`direction` text DEFAULT 'purchase' NOT NULL,
	`retailer_id` text,
	`order_number` text,
	`ordered_on` text NOT NULL,
	`status` text DEFAULT 'open' NOT NULL,
	`currency` text NOT NULL,
	`fx_rate_to_base` real,
	`subtotal_minor` integer DEFAULT 0 NOT NULL,
	`shipping_minor` integer DEFAULT 0 NOT NULL,
	`tax_minor` integer DEFAULT 0 NOT NULL,
	`fees_minor` integer DEFAULT 0 NOT NULL,
	`discount_minor` integer DEFAULT 0 NOT NULL,
	`shipping_cost_minor` integer DEFAULT 0 NOT NULL,
	`total_minor` integer DEFAULT 0 NOT NULL,
	`net_received_minor` integer,
	`allocation_method` text DEFAULT 'even' NOT NULL,
	`notes` text,
	FOREIGN KEY (`collection_id`) REFERENCES `collections`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`retailer_id`) REFERENCES `retailers`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "orders_direction_check" CHECK("orders"."direction" in ('purchase', 'sale')),
	CONSTRAINT "orders_status_check" CHECK("orders"."status" in ('open', 'partially_received', 'complete', 'cancelled')),
	CONSTRAINT "orders_allocation_method_check" CHECK("orders"."allocation_method" in ('even', 'by_price')),
	CONSTRAINT "orders_non_negative_check" CHECK("orders"."shipping_minor" >= 0 and "orders"."tax_minor" >= 0 and "orders"."fees_minor" >= 0 and "orders"."discount_minor" >= 0 and "orders"."shipping_cost_minor" >= 0),
	CONSTRAINT "orders_sale_only_fields_check" CHECK("orders"."direction" = 'sale' or ("orders"."shipping_cost_minor" = 0 and "orders"."net_received_minor" is null)),
	CONSTRAINT "orders_fx_rate_check" CHECK("orders"."fx_rate_to_base" > 0)
);
--> statement-breakpoint
CREATE INDEX `orders_date_idx` ON `orders` (`collection_id`,`ordered_on`);--> statement-breakpoint
CREATE INDEX `orders_retailer_idx` ON `orders` (`retailer_id`);--> statement-breakpoint
CREATE TABLE `payments` (
	`id` text PRIMARY KEY NOT NULL,
	`collection_id` text NOT NULL,
	`order_id` text NOT NULL,
	`kind` text NOT NULL,
	`paid_on` text NOT NULL,
	`amount_minor` integer NOT NULL,
	`currency` text NOT NULL,
	`method` text,
	`note` text,
	`created_at` integer NOT NULL,
	`created_by` text,
	FOREIGN KEY (`collection_id`) REFERENCES `collections`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`order_id`) REFERENCES `orders`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "payments_kind_check" CHECK("payments"."kind" in ('deposit', 'payment', 'balance', 'refund', 'adjustment')),
	CONSTRAINT "payments_amount_check" CHECK("payments"."amount_minor" >= 0)
);
--> statement-breakpoint
CREATE INDEX `payments_order_idx` ON `payments` (`order_id`);--> statement-breakpoint
CREATE TABLE `valuations` (
	`id` text PRIMARY KEY NOT NULL,
	`collection_id` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`created_by` text,
	`version` integer DEFAULT 1 NOT NULL,
	`deleted_at` integer,
	`item_id` text NOT NULL,
	`kind` text NOT NULL,
	`amount_minor` integer NOT NULL,
	`currency` text NOT NULL,
	`basis` text DEFAULT 'total' NOT NULL,
	`as_of_on` text NOT NULL,
	`source` text DEFAULT 'manual' NOT NULL,
	`source_url` text,
	`note` text,
	FOREIGN KEY (`collection_id`) REFERENCES `collections`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`item_id`) REFERENCES `items`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "valuations_kind_check" CHECK("valuations"."kind" in ('replacement', 'actual_cash', 'market', 'appraisal')),
	CONSTRAINT "valuations_basis_check" CHECK("valuations"."basis" in ('total', 'per_pack', 'per_piece')),
	CONSTRAINT "valuations_source_check" CHECK("valuations"."source" in ('manual', 'msrp', 'retailer_price', 'sold_listing', 'appraisal')),
	CONSTRAINT "valuations_amount_check" CHECK("valuations"."amount_minor" >= 0)
);
--> statement-breakpoint
CREATE INDEX `valuations_item_idx` ON `valuations` (`item_id`,`kind`,`as_of_on`);--> statement-breakpoint
CREATE TABLE `attachment_links` (
	`id` text PRIMARY KEY NOT NULL,
	`collection_id` text NOT NULL,
	`attachment_id` text NOT NULL,
	`item_id` text,
	`order_id` text,
	`modification_id` text,
	`product_id` text,
	`valuation_id` text,
	`tag` text DEFAULT 'photo' NOT NULL,
	`is_primary` integer DEFAULT false NOT NULL,
	`is_shareable` integer DEFAULT false NOT NULL,
	`caption` text,
	`sort_order` integer DEFAULT 0 NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`collection_id`) REFERENCES `collections`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`attachment_id`) REFERENCES `attachments`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`item_id`) REFERENCES `items`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`order_id`) REFERENCES `orders`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`modification_id`) REFERENCES `modifications`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`product_id`) REFERENCES `products`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`valuation_id`) REFERENCES `valuations`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "attachment_links_tag_check" CHECK("attachment_links"."tag" in ('photo', 'invoice', 'manual', 'appraisal', 'other')),
	CONSTRAINT "attachment_links_is_primary_check" CHECK("attachment_links"."is_primary" in (0, 1)),
	CONSTRAINT "attachment_links_is_shareable_check" CHECK("attachment_links"."is_shareable" in (0, 1)),
	CONSTRAINT "attachment_links_one_target_check" CHECK((("attachment_links"."item_id" is not null) + ("attachment_links"."order_id" is not null) + ("attachment_links"."modification_id" is not null) + ("attachment_links"."product_id" is not null) + ("attachment_links"."valuation_id" is not null)) = 1)
);
--> statement-breakpoint
CREATE INDEX `attachment_links_attachment_idx` ON `attachment_links` (`attachment_id`);--> statement-breakpoint
CREATE INDEX `attachment_links_item_id_idx` ON `attachment_links` (`item_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `attachment_links_item_id_primary_uq` ON `attachment_links` (`item_id`) WHERE "attachment_links"."is_primary" = 1 and "attachment_links"."item_id" is not null;--> statement-breakpoint
CREATE INDEX `attachment_links_order_id_idx` ON `attachment_links` (`order_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `attachment_links_order_id_primary_uq` ON `attachment_links` (`order_id`) WHERE "attachment_links"."is_primary" = 1 and "attachment_links"."order_id" is not null;--> statement-breakpoint
CREATE INDEX `attachment_links_modification_id_idx` ON `attachment_links` (`modification_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `attachment_links_modification_id_primary_uq` ON `attachment_links` (`modification_id`) WHERE "attachment_links"."is_primary" = 1 and "attachment_links"."modification_id" is not null;--> statement-breakpoint
CREATE INDEX `attachment_links_product_id_idx` ON `attachment_links` (`product_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `attachment_links_product_id_primary_uq` ON `attachment_links` (`product_id`) WHERE "attachment_links"."is_primary" = 1 and "attachment_links"."product_id" is not null;--> statement-breakpoint
CREATE INDEX `attachment_links_valuation_id_idx` ON `attachment_links` (`valuation_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `attachment_links_valuation_id_primary_uq` ON `attachment_links` (`valuation_id`) WHERE "attachment_links"."is_primary" = 1 and "attachment_links"."valuation_id" is not null;--> statement-breakpoint
CREATE TABLE `attachments` (
	`id` text PRIMARY KEY NOT NULL,
	`collection_id` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`created_by` text,
	`version` integer DEFAULT 1 NOT NULL,
	`deleted_at` integer,
	`sha256` text NOT NULL,
	`size_bytes` integer NOT NULL,
	`mime_type` text NOT NULL,
	`original_filename` text,
	`width_px` integer,
	`height_px` integer,
	`has_thumbnail` integer DEFAULT false NOT NULL,
	`metadata_stripped` integer DEFAULT false NOT NULL,
	FOREIGN KEY (`collection_id`) REFERENCES `collections`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "attachments_has_thumbnail_check" CHECK("attachments"."has_thumbnail" in (0, 1)),
	CONSTRAINT "attachments_metadata_stripped_check" CHECK("attachments"."metadata_stripped" in (0, 1))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `attachments_sha256_uq` ON `attachments` (`collection_id`,`sha256`);--> statement-breakpoint
CREATE TABLE `audit_log` (
	`id` text PRIMARY KEY NOT NULL,
	`collection_id` text NOT NULL,
	`occurred_at` integer NOT NULL,
	`actor_kind` text NOT NULL,
	`actor_user_id` text,
	`actor_token_id` text,
	`action` text NOT NULL,
	`target_type` text NOT NULL,
	`target_id` text NOT NULL,
	`changes` text NOT NULL,
	`request_id` text,
	FOREIGN KEY (`collection_id`) REFERENCES `collections`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`actor_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`actor_token_id`) REFERENCES `api_tokens`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "audit_log_actor_kind_check" CHECK("audit_log"."actor_kind" in ('user', 'token', 'import', 'system')),
	CONSTRAINT "audit_log_action_check" CHECK("audit_log"."action" in ('create', 'update', 'delete', 'restore', 'merge', 'status_change')),
	CONSTRAINT "audit_log_changes_check" CHECK(json_valid("audit_log"."changes"))
);
--> statement-breakpoint
CREATE INDEX `audit_log_target_idx` ON `audit_log` (`collection_id`,`target_type`,`target_id`);--> statement-breakpoint
CREATE INDEX `audit_log_time_idx` ON `audit_log` (`collection_id`,`occurred_at`);--> statement-breakpoint
CREATE TABLE `client_ops` (
	`collection_id` text NOT NULL,
	`client_op_id` text NOT NULL,
	`op_kind` text NOT NULL,
	`result` text NOT NULL,
	`applied_at` integer NOT NULL,
	PRIMARY KEY(`collection_id`, `client_op_id`),
	FOREIGN KEY (`collection_id`) REFERENCES `collections`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "client_ops_result_check" CHECK(json_valid("client_ops"."result"))
);
--> statement-breakpoint
CREATE TABLE `external_refs` (
	`id` text PRIMARY KEY NOT NULL,
	`collection_id` text NOT NULL,
	`system` text NOT NULL,
	`profile` text DEFAULT '' NOT NULL,
	`target_type` text NOT NULL,
	`target_id` text NOT NULL,
	`external_id` text NOT NULL,
	`export_suffix` text,
	`last_synced_at` integer,
	`last_fingerprint` text,
	`extra` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`collection_id`) REFERENCES `collections`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "external_refs_system_check" CHECK("external_refs"."system" in ('jmri_roster', 'jmri_ops_car', 'jmri_ops_engine', 'community')),
	CONSTRAINT "external_refs_extra_check" CHECK(json_valid("external_refs"."extra"))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `external_refs_uq` ON `external_refs` (`collection_id`,`system`,`profile`,`external_id`);--> statement-breakpoint
CREATE INDEX `external_refs_target_idx` ON `external_refs` (`target_type`,`target_id`);--> statement-breakpoint
CREATE TABLE `import_batch_rows` (
	`id` text PRIMARY KEY NOT NULL,
	`batch_id` text NOT NULL,
	`target_type` text NOT NULL,
	`target_id` text NOT NULL,
	`action` text NOT NULL,
	`source_sheet` text,
	`source_row` integer,
	FOREIGN KEY (`batch_id`) REFERENCES `import_batches`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "import_batch_rows_action_check" CHECK("import_batch_rows"."action" in ('created', 'updated'))
);
--> statement-breakpoint
CREATE INDEX `import_batch_rows_batch_idx` ON `import_batch_rows` (`batch_id`);--> statement-breakpoint
CREATE INDEX `import_batch_rows_target_idx` ON `import_batch_rows` (`target_type`,`target_id`);--> statement-breakpoint
CREATE TABLE `import_batches` (
	`id` text PRIMARY KEY NOT NULL,
	`collection_id` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`created_by` text,
	`version` integer DEFAULT 1 NOT NULL,
	`deleted_at` integer,
	`source_kind` text NOT NULL,
	`source_filename` text,
	`source_attachment_id` text,
	`mapping_id` text,
	`status` text DEFAULT 'previewed' NOT NULL,
	`summary` text NOT NULL,
	`applied_at` integer,
	`undone_at` integer,
	FOREIGN KEY (`collection_id`) REFERENCES `collections`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`source_attachment_id`) REFERENCES `attachments`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`mapping_id`) REFERENCES `import_mappings`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "import_batches_source_kind_check" CHECK("import_batches"."source_kind" in ('xlsx', 'csv', 'jmri_roster', 'jmri_ops', 'archive')),
	CONSTRAINT "import_batches_status_check" CHECK("import_batches"."status" in ('previewed', 'applied', 'undone', 'failed')),
	CONSTRAINT "import_batches_summary_check" CHECK(json_valid("import_batches"."summary"))
);
--> statement-breakpoint
CREATE INDEX `import_batches_collection_idx` ON `import_batches` (`collection_id`);--> statement-breakpoint
CREATE TABLE `import_mappings` (
	`id` text PRIMARY KEY NOT NULL,
	`collection_id` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`created_by` text,
	`version` integer DEFAULT 1 NOT NULL,
	`deleted_at` integer,
	`name` text NOT NULL,
	`source_kind` text NOT NULL,
	`sheet_name` text,
	`header_fingerprint` text,
	`config` text NOT NULL,
	FOREIGN KEY (`collection_id`) REFERENCES `collections`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "import_mappings_source_kind_check" CHECK("import_mappings"."source_kind" in ('xlsx', 'csv', 'jmri_roster', 'jmri_ops', 'archive')),
	CONSTRAINT "import_mappings_config_check" CHECK(json_valid("import_mappings"."config"))
);
--> statement-breakpoint
CREATE INDEX `import_mappings_fingerprint_idx` ON `import_mappings` (`collection_id`,`header_fingerprint`);