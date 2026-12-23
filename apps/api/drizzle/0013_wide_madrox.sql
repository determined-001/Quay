CREATE TABLE `protected_order_events` (
	`event_id` text PRIMARY KEY NOT NULL,
	`contract_id` text NOT NULL,
	`order_id` text NOT NULL,
	`kind` text NOT NULL,
	`seller` text NOT NULL,
	`buyer` text NOT NULL,
	`amount` text NOT NULL,
	`remaining` text NOT NULL,
	`accept_deadline` integer,
	`release_at` integer,
	`tx_hash` text NOT NULL,
	`ledger` integer NOT NULL,
	`ledger_closed_at` integer NOT NULL,
	`notified_at` integer,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `protected_order_events_seller_kind_ledger_idx` ON `protected_order_events` (`seller`,`kind`,`ledger`);--> statement-breakpoint
CREATE INDEX `protected_order_events_order_id_idx` ON `protected_order_events` (`order_id`);--> statement-breakpoint
CREATE INDEX `protected_order_events_notified_at_idx` ON `protected_order_events` (`notified_at`);--> statement-breakpoint
CREATE TABLE `protected_orders` (
	`order_id` text PRIMARY KEY NOT NULL,
	`contract_id` text NOT NULL,
	`link_id` text,
	`duplicate` integer DEFAULT false NOT NULL,
	`seller` text NOT NULL,
	`buyer` text NOT NULL,
	`asset_code` text NOT NULL,
	`asset_issuer` text,
	`amount` text NOT NULL,
	`remaining` text NOT NULL,
	`refunded_total` text NOT NULL,
	`released_amount` text NOT NULL,
	`reclaimed_amount` text NOT NULL,
	`state` text NOT NULL,
	`paid_at` integer NOT NULL,
	`accept_deadline` integer NOT NULL,
	`release_secs` integer,
	`accepted_at` integer,
	`release_at` integer,
	`closed_at` integer,
	`last_event_id` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `protected_orders_seller_state_idx` ON `protected_orders` (`seller`,`state`);--> statement-breakpoint
CREATE INDEX `protected_orders_link_id_idx` ON `protected_orders` (`link_id`);--> statement-breakpoint
CREATE INDEX `protected_orders_state_accept_deadline_idx` ON `protected_orders` (`state`,`accept_deadline`);