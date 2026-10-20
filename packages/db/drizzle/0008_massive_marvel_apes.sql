CREATE TABLE `room_docs` (
	`id` text PRIMARY KEY NOT NULL,
	`room_id` text NOT NULL,
	`asset_id` text,
	`title` text NOT NULL,
	`mime` text NOT NULL,
	`text` text NOT NULL,
	`pinned` integer DEFAULT false NOT NULL,
	`uploader_id` text NOT NULL,
	`status` text DEFAULT 'ready' NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`room_id`) REFERENCES `rooms`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`asset_id`) REFERENCES `file_assets`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `room_docs_room_idx` ON `room_docs` (`room_id`);