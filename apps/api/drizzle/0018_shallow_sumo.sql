CREATE TABLE `seller_alerts` (
	`seller_id` text PRIMARY KEY NOT NULL,
	`email_encrypted` text,
	`pending_encrypted` text,
	`code_encrypted` text,
	`code_expires_at` integer,
	`code_attempts` integer DEFAULT 0 NOT NULL,
	`updated_at` integer NOT NULL
);
