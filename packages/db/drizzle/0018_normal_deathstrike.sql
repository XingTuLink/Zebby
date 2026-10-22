CREATE TABLE `doc_chunk_vectors` (
	`chunk_id` text PRIMARY KEY NOT NULL,
	`room_id` text NOT NULL,
	`model_name` text NOT NULL,
	`dims` integer NOT NULL,
	`vector` blob NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`chunk_id`) REFERENCES `doc_chunks`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`room_id`) REFERENCES `rooms`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `doc_chunk_vectors_room_idx` ON `doc_chunk_vectors` (`room_id`);--> statement-breakpoint
CREATE TABLE `embedding_configs` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`name` text NOT NULL,
	`protocol` text NOT NULL,
	`base_url` text NOT NULL,
	`model_name` text NOT NULL,
	`api_key_encrypted` text,
	`key_enc_version` integer DEFAULT 0 NOT NULL,
	`dims` integer DEFAULT 0 NOT NULL,
	`enabled` integer DEFAULT true NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `embedding_configs_workspace_enabled_uq` ON `embedding_configs` (`workspace_id`) WHERE "embedding_configs"."enabled" = 1;