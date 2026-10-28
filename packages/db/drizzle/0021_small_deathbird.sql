ALTER TABLE `model_configs` ADD `kind` text DEFAULT 'llm' NOT NULL;--> statement-breakpoint
ALTER TABLE `model_configs` ADD `capability` text;--> statement-breakpoint
CREATE UNIQUE INDEX `model_configs_default_per_kind_uq` ON `model_configs` (`workspace_id`,`kind`) WHERE "model_configs"."is_default" = 1;