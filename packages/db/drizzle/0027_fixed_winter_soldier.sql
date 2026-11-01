CREATE TABLE `task_proposals` (
	`id` text PRIMARY KEY NOT NULL,
	`room_id` text NOT NULL,
	`message_id` text,
	`dedupe_key` text,
	`draft_json` text NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`created_at` integer NOT NULL,
	`resolved_at` integer,
	`resolved_by` text,
	FOREIGN KEY (`room_id`) REFERENCES `rooms`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `task_proposals_room_status_idx` ON `task_proposals` (`room_id`,`status`);--> statement-breakpoint
CREATE INDEX `task_proposals_dedupe_idx` ON `task_proposals` (`dedupe_key`);