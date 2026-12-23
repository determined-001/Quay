CREATE TABLE `contract_event_cursors` (
	`contract_id` text PRIMARY KEY NOT NULL,
	`cursor` text NOT NULL,
	`last_ledger` integer NOT NULL,
	`last_ledger_closed_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
