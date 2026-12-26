ALTER TABLE attachments ADD COLUMN deleted INTEGER CHECK(deleted IS NULL OR message IS NOT NULL);
--> statement-breakpoint
CREATE UNIQUE INDEX attachment_deletions ON attachments(deleted) WHERE deleted IS NOT NULL;
