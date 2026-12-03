CREATE TABLE `intervals` (
	`owner` text NOT NULL,
	`id` text NOT NULL,
	`kind` text NOT NULL,
	`content` text NOT NULL,
	`start` integer NOT NULL,
	`end` integer,
	PRIMARY KEY(`owner`, `id`),
	CONSTRAINT "interval_kind" CHECK("intervals"."kind" IN ('task', 'interrupt')),
	CONSTRAINT "positive_interval" CHECK("intervals"."end" IS NULL OR "intervals"."end" > "intervals"."start")
);
--> statement-breakpoint
CREATE UNIQUE INDEX `one_active_interval` ON `intervals` (`owner`) WHERE "intervals"."end" IS NULL;--> statement-breakpoint
CREATE TABLE `operations` (
	`owner` text NOT NULL,
	`op_id` text NOT NULL,
	`outcome` text NOT NULL,
	`base_version` integer,
	`command` text,
	PRIMARY KEY(`owner`, `op_id`),
	CONSTRAINT "receipt_shape" CHECK(
    ("operations"."outcome" = 'unapplied' AND "operations"."base_version" IS NULL AND "operations"."command" IS NULL)
    OR ("operations"."outcome" = 'applied' AND "operations"."base_version" IS NOT NULL AND "operations"."base_version" >= 0
      AND "operations"."command" IS NOT NULL AND json_valid("operations"."command"))
  )
);
--> statement-breakpoint
CREATE UNIQUE INDEX `one_operation_per_version` ON `operations` (`owner`,`base_version`);--> statement-breakpoint
CREATE TABLE `tracking_state` (
	`owner` text PRIMARY KEY NOT NULL,
	`version` integer NOT NULL,
	`presets` text NOT NULL,
	`recent` text NOT NULL,
	`resume` text,
	`carry` integer NOT NULL,
	`last_boundary` integer,
	CONSTRAINT "valid_version" CHECK("tracking_state"."version" >= 0)
);
