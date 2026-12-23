CREATE TABLE `protected_prepared_txs` (
	`id` text PRIMARY KEY NOT NULL,
	`link_id` text NOT NULL,
	`order_id` text NOT NULL,
	`action` text NOT NULL,
	`source` text NOT NULL,
	`amount` text,
	`unsigned_tx_hash` text NOT NULL,
	`expires_at` integer NOT NULL,
	`submitted_tx_hash` text,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `protected_prepared_txs_order_id_idx` ON `protected_prepared_txs` (`order_id`,`action`);