ALTER TABLE `import_batches` ADD `request_id` text;--> statement-breakpoint
CREATE UNIQUE INDEX `import_batches_collection_request_uq` ON `import_batches` (`collection_id`,`request_id`);