DROP INDEX `reactions_message_kind_voter_uq`;--> statement-breakpoint
CREATE INDEX `reactions_message_kind_idx` ON `reactions` (`message_id`,`kind`);