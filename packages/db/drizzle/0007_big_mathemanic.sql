ALTER TABLE `model_configs` ADD `is_default` integer DEFAULT false NOT NULL;--> statement-breakpoint
-- 存量库沿用「最早配置」作为默认，避免升级后没有显式默认
UPDATE `model_configs`
SET `is_default` = true
WHERE `id` = (
	SELECT `id` FROM `model_configs` ORDER BY `created_at` ASC LIMIT 1
);
