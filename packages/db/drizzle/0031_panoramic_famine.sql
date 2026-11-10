ALTER TABLE `plan_steps` ADD `assignee_persona_id` text;--> statement-breakpoint
ALTER TABLE `plan_steps` ADD `assignee_name` text;--> statement-breakpoint
ALTER TABLE `plan_steps` ADD `assignee_fallback` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `plan_steps` ADD `depends_on` text;