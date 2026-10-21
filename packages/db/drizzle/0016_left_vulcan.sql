ALTER TABLE `personas` ADD `default_seat_role` text;--> statement-breakpoint
CREATE UNIQUE INDEX `personas_default_seat_role_uq` ON `personas` (`workspace_id`,`default_seat_role`) WHERE "personas"."default_seat_role" is not null and "personas"."archived_at" is null;--> statement-breakpoint
ALTER TABLE `rooms` DROP COLUMN `template`;