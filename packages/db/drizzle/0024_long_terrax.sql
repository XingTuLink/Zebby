CREATE TABLE `config_proposals` (
	`id` text PRIMARY KEY NOT NULL,
	`room_id` text NOT NULL,
	`message_id` text NOT NULL,
	`persona_id` text NOT NULL,
	`action` text NOT NULL,
	`input_json` text NOT NULL,
	`before_json` text NOT NULL,
	`after_json` text,
	`changes_json` text NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`error_key` text,
	`created_at` integer NOT NULL,
	`resolved_at` integer,
	`resolved_by` text,
	FOREIGN KEY (`room_id`) REFERENCES `rooms`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `config_proposals_room_idx` ON `config_proposals` (`room_id`);--> statement-breakpoint
CREATE INDEX `config_proposals_status_idx` ON `config_proposals` (`room_id`,`status`);