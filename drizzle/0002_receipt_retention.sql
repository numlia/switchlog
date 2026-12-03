CREATE TABLE `receipt_archive` (
	`owner` text PRIMARY KEY NOT NULL,
	`retired` integer NOT NULL,
	`applied` integer NOT NULL
);
--> statement-breakpoint
ALTER TABLE `operations` ADD `recorded_at` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `operations` ADD `issued_cursor` integer DEFAULT 0 NOT NULL;
