ALTER TABLE `rooms` ADD `password_hash` text;--> statement-breakpoint
ALTER TABLE `sessions` ADD `unlocked_rooms_json` text DEFAULT '[]' NOT NULL;