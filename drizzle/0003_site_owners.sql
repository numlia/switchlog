CREATE TABLE `site_owners` (
	`account` text PRIMARY KEY NOT NULL,
	`owner` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `site_owners_owner_unique` ON `site_owners` (`owner`);