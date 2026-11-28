ALTER TABLE `payments` ADD `reference` text;--> statement-breakpoint
ALTER TABLE `payments` ADD `receipt_link_id` text REFERENCES attachment_links(id);