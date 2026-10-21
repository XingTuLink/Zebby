CREATE TABLE `room_write_proposals` (
	`id` text PRIMARY KEY NOT NULL,
	`room_id` text NOT NULL,
	`message_id` text NOT NULL,
	`persona_id` text NOT NULL,
	`dir_name` text NOT NULL,
	`file_name` text NOT NULL,
	`title` text NOT NULL,
	`content` text NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`doc_id` text,
	`created_at` integer NOT NULL,
	`resolved_at` integer,
	`resolved_by` text,
	FOREIGN KEY (`room_id`) REFERENCES `rooms`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `room_write_proposals_room_idx` ON `room_write_proposals` (`room_id`);--> statement-breakpoint
CREATE INDEX `room_write_proposals_status_idx` ON `room_write_proposals` (`room_id`,`status`);
