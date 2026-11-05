CREATE TABLE `plan_steps` (
	`id` text PRIMARY KEY NOT NULL,
	`plan_id` text NOT NULL,
	`ordinal` integer NOT NULL,
	`title` text NOT NULL,
	`instruction` text NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`output_summary` text,
	`error` text,
	`started_at` integer,
	`finished_at` integer,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`plan_id`) REFERENCES `room_plans`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `plan_steps_plan_ordinal_idx` ON `plan_steps` (`plan_id`,`ordinal`);--> statement-breakpoint
CREATE TABLE `room_plans` (
	`id` text PRIMARY KEY NOT NULL,
	`room_id` text NOT NULL,
	`task_id` text,
	`task_run_id` text,
	`goal` text NOT NULL,
	`status` text DEFAULT 'running' NOT NULL,
	`revision` integer DEFAULT 0 NOT NULL,
	`reason` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`finished_at` integer,
	FOREIGN KEY (`room_id`) REFERENCES `rooms`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`task_id`) REFERENCES `room_tasks`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`task_run_id`) REFERENCES `room_task_runs`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `room_plans_room_idx` ON `room_plans` (`room_id`);--> statement-breakpoint
CREATE INDEX `room_plans_task_run_idx` ON `room_plans` (`task_run_id`);--> statement-breakpoint
CREATE INDEX `room_plans_task_idx` ON `room_plans` (`task_id`);