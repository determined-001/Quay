CREATE TABLE `seller_settings` (
	`seller_id` text PRIMARY KEY NOT NULL,
	`show_transactions` integer DEFAULT false NOT NULL,
	`updated_at` integer NOT NULL
);
