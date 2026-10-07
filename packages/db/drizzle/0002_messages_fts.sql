-- 消息全文检索：FTS5 虚表。
-- content 存入前由应用层做分词预处理（汉字逐字空格化），unicode61 因此按字建索引；
-- 增/改索引由应用层在消息写事务内同步（见 search.ts），这里只保留删除触发器兜底。
CREATE VIRTUAL TABLE `messages_fts` USING fts5(
	`message_id` UNINDEXED,
	`room_id` UNINDEXED,
	`content`,
	tokenize = 'unicode61'
);
--> statement-breakpoint
CREATE TRIGGER `messages_ad` AFTER DELETE ON `messages` BEGIN
	DELETE FROM `messages_fts` WHERE `message_id` = OLD.`id`;
END;
