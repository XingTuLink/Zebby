CREATE TABLE `doc_chunks` (
	`id` text PRIMARY KEY NOT NULL,
	`room_id` text NOT NULL,
	`doc_id` text NOT NULL,
	`seq` integer NOT NULL,
	`heading_path` text DEFAULT '' NOT NULL,
	`content` text NOT NULL,
	`char_start` integer DEFAULT 0 NOT NULL,
	`char_end` integer DEFAULT 0 NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`room_id`) REFERENCES `rooms`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`doc_id`) REFERENCES `room_docs`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `doc_chunks_room_idx` ON `doc_chunks` (`room_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `doc_chunks_doc_seq_uq` ON `doc_chunks` (`doc_id`,`seq`);--> statement-breakpoint
CREATE TABLE `room_evidences` (
	`id` text PRIMARY KEY NOT NULL,
	`room_id` text NOT NULL,
	`trigger_message_id` text NOT NULL,
	`query` text NOT NULL,
	`items_json` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`room_id`) REFERENCES `rooms`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `room_evidences_room_created_idx` ON `room_evidences` (`room_id`,`created_at`);--> statement-breakpoint
CREATE VIRTUAL TABLE `doc_chunks_fts` USING fts5(
	`chunk_id` UNINDEXED,
	`room_id` UNINDEXED,
	`content`,
	tokenize = 'unicode61'
);--> statement-breakpoint
CREATE TRIGGER `doc_chunks_ad` AFTER DELETE ON `doc_chunks` BEGIN
	DELETE FROM `doc_chunks_fts` WHERE `chunk_id` = OLD.`id`;
END;
