CREATE TABLE `user_profiles` (
	`id` text PRIMARY KEY NOT NULL,
	`display_name` text NOT NULL,
	`avatar_kind` text DEFAULT 'default' NOT NULL,
	`avatar_ref` text,
	`bio` text DEFAULT '' NOT NULL,
	`contact` text DEFAULT '' NOT NULL,
	`contact_visibility` text DEFAULT 'workspace' NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `workspaces` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`background` text,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `model_configs` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`name` text NOT NULL,
	`protocol` text NOT NULL,
	`base_url` text NOT NULL,
	`model_name` text NOT NULL,
	`api_key_encrypted` text,
	`key_enc_version` integer DEFAULT 0 NOT NULL,
	`price_input_per_mtok` real DEFAULT 0 NOT NULL,
	`price_output_per_mtok` real DEFAULT 0 NOT NULL,
	`enabled` integer DEFAULT true NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `personas` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`model_config_id` text NOT NULL,
	`name` text NOT NULL,
	`name_key` text NOT NULL,
	`avatar_kind` text DEFAULT 'default' NOT NULL,
	`avatar_ref` text,
	`personality` text DEFAULT '' NOT NULL,
	`created_at` integer NOT NULL,
	`archived_at` integer,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`model_config_id`) REFERENCES `model_configs`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `personas_workspace_name_key_uq` ON `personas` (`workspace_id`,`name_key`);--> statement-breakpoint
CREATE TABLE `room_members` (
	`id` text PRIMARY KEY NOT NULL,
	`room_id` text NOT NULL,
	`member_kind` text NOT NULL,
	`persona_id` text,
	`user_id` text,
	`display_name` text NOT NULL,
	`seat_role` text,
	`is_temp_visitor` integer DEFAULT false NOT NULL,
	`online` integer DEFAULT false NOT NULL,
	`cost_owner_kind` text NOT NULL,
	`cost_owner_ref` text NOT NULL,
	`joined_at` integer NOT NULL,
	`left_at` integer,
	FOREIGN KEY (`room_id`) REFERENCES `rooms`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`persona_id`) REFERENCES `personas`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `room_members_room_idx` ON `room_members` (`room_id`);--> statement-breakpoint
CREATE TABLE `rooms` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`title` text NOT NULL,
	`mode` text NOT NULL,
	`template` text,
	`enabled_clerk` integer DEFAULT false NOT NULL,
	`enabled_facilitator` integer DEFAULT false NOT NULL,
	`enabled_draftsperson` integer DEFAULT false NOT NULL,
	`status` text DEFAULT 'open' NOT NULL,
	`facilitator_persona_id` text,
	`draftsperson_policy` text DEFAULT 'rotate' NOT NULL,
	`budget_tokens` integer,
	`budget_cost` real,
	`max_rounds` integer,
	`idle_close_policy` text,
	`settings_json` text DEFAULT '{}' NOT NULL,
	`current_summary_version_id` text,
	`created_by` text NOT NULL,
	`created_at` integer NOT NULL,
	`closed_at` integer,
	`archived_at` integer,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`facilitator_persona_id`) REFERENCES `personas`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `message_refs` (
	`id` text PRIMARY KEY NOT NULL,
	`message_id` text NOT NULL,
	`ref_message_id` text NOT NULL,
	`excerpt` text NOT NULL,
	FOREIGN KEY (`message_id`) REFERENCES `messages`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`ref_message_id`) REFERENCES `messages`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `message_refs_pair_uq` ON `message_refs` (`message_id`,`ref_message_id`);--> statement-breakpoint
CREATE TABLE `messages` (
	`id` text PRIMARY KEY NOT NULL,
	`room_id` text NOT NULL,
	`sender_kind` text NOT NULL,
	`sender_id` text,
	`type` text NOT NULL,
	`payload_json` text NOT NULL,
	`thread_root_id` text,
	`reply_to_id` text,
	`pinned` integer DEFAULT false NOT NULL,
	`status` text DEFAULT 'streaming' NOT NULL,
	`tokens_in` integer DEFAULT 0 NOT NULL,
	`tokens_out` integer DEFAULT 0 NOT NULL,
	`cost` real DEFAULT 0 NOT NULL,
	`cost_estimated` integer DEFAULT false NOT NULL,
	`model_config_id` text,
	`persona_id` text,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`room_id`) REFERENCES `rooms`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`model_config_id`) REFERENCES `model_configs`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`persona_id`) REFERENCES `personas`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `messages_room_created_idx` ON `messages` (`room_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `messages_thread_idx` ON `messages` (`thread_root_id`);--> statement-breakpoint
CREATE TABLE `persona_signal_totals` (
	`persona_id` text PRIMARY KEY NOT NULL,
	`flowers` integer DEFAULT 0 NOT NULL,
	`tomatoes` integer DEFAULT 0 NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`persona_id`) REFERENCES `personas`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `persona_tags` (
	`id` text PRIMARY KEY NOT NULL,
	`persona_id` text NOT NULL,
	`tag_text` text NOT NULL,
	`tag_key` text NOT NULL,
	`created_by` text NOT NULL,
	`created_at` integer NOT NULL,
	`revoked_by` text,
	`revoked_at` integer,
	FOREIGN KEY (`persona_id`) REFERENCES `personas`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `persona_tags_active_uq` ON `persona_tags` (`persona_id`,`tag_key`) WHERE "persona_tags"."revoked_at" is null;--> statement-breakpoint
CREATE TABLE `reactions` (
	`id` text PRIMARY KEY NOT NULL,
	`message_id` text NOT NULL,
	`persona_id` text NOT NULL,
	`kind` text NOT NULL,
	`voter_key` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`message_id`) REFERENCES `messages`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`persona_id`) REFERENCES `personas`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `reactions_message_kind_voter_uq` ON `reactions` (`message_id`,`kind`,`voter_key`);--> statement-breakpoint
CREATE INDEX `reactions_persona_idx` ON `reactions` (`persona_id`);--> statement-breakpoint
CREATE TABLE `tag_votes` (
	`id` text PRIMARY KEY NOT NULL,
	`tag_id` text NOT NULL,
	`voter_key` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`tag_id`) REFERENCES `persona_tags`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `tag_votes_tag_voter_uq` ON `tag_votes` (`tag_id`,`voter_key`);--> statement-breakpoint
CREATE TABLE `board_items` (
	`id` text PRIMARY KEY NOT NULL,
	`room_id` text NOT NULL,
	`content` text NOT NULL,
	`source_message_id` text,
	`raised_by` text NOT NULL,
	`raised_at` integer NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`assignee_kind` text,
	`assignee_ref` text,
	`decided_at` integer,
	`note` text DEFAULT '' NOT NULL,
	FOREIGN KEY (`room_id`) REFERENCES `rooms`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`source_message_id`) REFERENCES `messages`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `board_items_room_idx` ON `board_items` (`room_id`,`status`);--> statement-breakpoint
CREATE TABLE `cost_records` (
	`id` text PRIMARY KEY NOT NULL,
	`room_id` text NOT NULL,
	`message_id` text,
	`model_config_id` text NOT NULL,
	`persona_id` text,
	`tokens_in` integer DEFAULT 0 NOT NULL,
	`tokens_out` integer DEFAULT 0 NOT NULL,
	`cost` real DEFAULT 0 NOT NULL,
	`owner_kind` text NOT NULL,
	`owner_ref` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`room_id`) REFERENCES `rooms`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`message_id`) REFERENCES `messages`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`model_config_id`) REFERENCES `model_configs`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`persona_id`) REFERENCES `personas`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `cost_records_room_idx` ON `cost_records` (`room_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `cost_records_config_idx` ON `cost_records` (`model_config_id`);--> statement-breakpoint
CREATE TABLE `decision_objections` (
	`id` text PRIMARY KEY NOT NULL,
	`decision_id` text NOT NULL,
	`raiser_kind` text NOT NULL,
	`raiser_id` text NOT NULL,
	`content` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`decision_id`) REFERENCES `decisions`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `decisions` (
	`id` text PRIMARY KEY NOT NULL,
	`room_id` text NOT NULL,
	`draftsperson_persona_id` text,
	`body` text NOT NULL,
	`status` text DEFAULT 'draft' NOT NULL,
	`window_expires_at` integer,
	`signed_by` text,
	`signed_at` integer,
	`archived` integer DEFAULT false NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`room_id`) REFERENCES `rooms`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`draftsperson_persona_id`) REFERENCES `personas`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `decisions_room_idx` ON `decisions` (`room_id`,`status`);--> statement-breakpoint
CREATE TABLE `event_logs` (
	`id` text PRIMARY KEY NOT NULL,
	`room_id` text,
	`kind` text NOT NULL,
	`payload_json` text DEFAULT '{}' NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`room_id`) REFERENCES `rooms`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `event_logs_room_idx` ON `event_logs` (`room_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `summary_versions` (
	`id` text PRIMARY KEY NOT NULL,
	`room_id` text NOT NULL,
	`version` integer NOT NULL,
	`source` text NOT NULL,
	`body_json` text NOT NULL,
	`pinned_ids_json` text DEFAULT '[]' NOT NULL,
	`created_by` text NOT NULL,
	`created_at` integer NOT NULL,
	`superseded_at` integer,
	FOREIGN KEY (`room_id`) REFERENCES `rooms`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `summary_versions_room_idx` ON `summary_versions` (`room_id`,`version`);--> statement-breakpoint
CREATE TABLE `file_assets` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`room_id` text,
	`path` text NOT NULL,
	`kind` text NOT NULL,
	`size` integer DEFAULT 0 NOT NULL,
	`sha256` text NOT NULL,
	`status` text DEFAULT 'uploading' NOT NULL,
	`uploaded_at` integer NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`room_id`) REFERENCES `rooms`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `file_assets_workspace_idx` ON `file_assets` (`workspace_id`);