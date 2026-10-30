CREATE TABLE `room_task_runs` (
	`id` text PRIMARY KEY NOT NULL,
	`task_id` text NOT NULL,
	`room_id` text NOT NULL,
	`status` text NOT NULL,
	`trigger` text NOT NULL,
	`scheduled_for` integer,
	`started_at` integer,
	`finished_at` integer,
	`summary_text` text,
	`report_path` text,
	`message_id` text,
	`validation_json` text,
	`error` text,
	`degraded_reason` text,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`task_id`) REFERENCES `room_tasks`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`room_id`) REFERENCES `rooms`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `room_task_runs_task_started_idx` ON `room_task_runs` (`task_id`,`started_at`);--> statement-breakpoint
CREATE INDEX `room_task_runs_room_idx` ON `room_task_runs` (`room_id`);--> statement-breakpoint
CREATE TABLE `room_tasks` (
	`id` text PRIMARY KEY NOT NULL,
	`room_id` text NOT NULL,
	`name` text NOT NULL,
	`description` text DEFAULT '' NOT NULL,
	`cron_expr` text NOT NULL,
	`timezone` text NOT NULL,
	`executor_persona_id` text,
	`review_mode` text DEFAULT 'none' NOT NULL,
	`reviewer_persona_id` text,
	`catch_up` text DEFAULT 'skip' NOT NULL,
	`output_spec_json` text DEFAULT '{}' NOT NULL,
	`enabled` integer DEFAULT true NOT NULL,
	`next_run_at` integer,
	`last_run_at` integer,
	`last_run_status` text,
	`created_by_user_id` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`room_id`) REFERENCES `rooms`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`executor_persona_id`) REFERENCES `personas`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`reviewer_persona_id`) REFERENCES `personas`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `room_tasks_room_idx` ON `room_tasks` (`room_id`);--> statement-breakpoint
CREATE INDEX `room_tasks_next_run_idx` ON `room_tasks` (`next_run_at`);