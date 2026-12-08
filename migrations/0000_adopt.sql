-- Adoption of core's oracle_memories (arra-oracle-v3 migrations 0021, 0026, 0033, 0034, 0036, 0037 as one baseline), written
-- `IF NOT EXISTS` so a database that already has the table keeps every row and a fresh one gets the 17 columns and 8 indexes.
-- Nothing here drops or rewrites a row. oracle_entity_links is NOT memory's (it is the search stack's) and is not touched.
CREATE TABLE IF NOT EXISTS `oracle_memories` (
	`id` text PRIMARY KEY NOT NULL,
	`content` text NOT NULL,
	`title` text,
	`tags` text DEFAULT '[]' NOT NULL,
	`source` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`tenant_id` text DEFAULT 'default' NOT NULL,
	`valid_from` integer,
	`valid_to` integer,
	`superseded_at` integer,
	`superseded_reason` text,
	`superseded_by` text,
	`tier` text DEFAULT 'warm' NOT NULL,
	`heat_score` real DEFAULT 0 NOT NULL,
	`usage_count` integer DEFAULT 0 NOT NULL,
	`last_accessed_at` integer
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_memory_created` ON `oracle_memories` (`created_at`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_memory_title` ON `oracle_memories` (`title`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_memory_source` ON `oracle_memories` (`source`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_memory_tenant_created` ON `oracle_memories` (`tenant_id`,`created_at`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_memory_tenant_valid_time` ON `oracle_memories` (`tenant_id`,`valid_from`,`valid_to`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_memory_tenant_superseded` ON `oracle_memories` (`tenant_id`,`superseded_at`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_memory_superseded_by` ON `oracle_memories` (`superseded_by`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_memory_tenant_tier_heat` ON `oracle_memories` (`tenant_id`,`tier`,`heat_score`);
