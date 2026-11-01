ALTER TABLE `model_configs` ADD `provider_preset` text;--> statement-breakpoint
ALTER TABLE `model_configs` ADD `input_modalities` text;--> statement-breakpoint
ALTER TABLE `model_configs` ADD `supports_tools` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `model_configs` ADD `supports_reasoning` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `config_proposals` ADD `secrets_encrypted` text;