CREATE TABLE `mcp_servers` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`name` text NOT NULL,
	`name_key` text NOT NULL,
	`transport` text NOT NULL,
	`command` text,
	`args_json` text DEFAULT '[]' NOT NULL,
	`cwd` text,
	`env_encrypted` text,
	`url` text,
	`headers_encrypted` text,
	`enabled` integer DEFAULT true NOT NULL,
	`connect_timeout_ms` integer DEFAULT 30000 NOT NULL,
	`call_timeout_ms` integer DEFAULT 30000 NOT NULL,
	`last_probe_at` integer,
	`last_probe_ok` integer,
	`last_probe_error_key` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`archived_at` integer,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `mcp_servers_workspace_name_key_uq` ON `mcp_servers` (`workspace_id`,`name_key`) WHERE "mcp_servers"."archived_at" is null;--> statement-breakpoint
CREATE INDEX `mcp_servers_workspace_idx` ON `mcp_servers` (`workspace_id`);--> statement-breakpoint
CREATE TABLE `mcp_tools` (
	`id` text PRIMARY KEY NOT NULL,
	`server_id` text NOT NULL,
	`name` text NOT NULL,
	`description` text DEFAULT '' NOT NULL,
	`input_schema_json` text DEFAULT '{}' NOT NULL,
	`fetched_at` integer NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`server_id`) REFERENCES `mcp_servers`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `mcp_tools_server_name_uq` ON `mcp_tools` (`server_id`,`name`);--> statement-breakpoint
CREATE INDEX `mcp_tools_server_idx` ON `mcp_tools` (`server_id`);--> statement-breakpoint
CREATE TABLE `persona_mcp_tools` (
	`persona_id` text NOT NULL,
	`server_id` text NOT NULL,
	`tool_name` text NOT NULL,
	`created_at` integer NOT NULL,
	PRIMARY KEY(`persona_id`, `server_id`, `tool_name`),
	FOREIGN KEY (`persona_id`) REFERENCES `personas`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`server_id`) REFERENCES `mcp_servers`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `persona_mcp_tools_server_idx` ON `persona_mcp_tools` (`server_id`);