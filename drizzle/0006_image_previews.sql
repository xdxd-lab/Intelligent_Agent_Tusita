ALTER TABLE attachments ADD COLUMN preview_size INTEGER NOT NULL DEFAULT 0 CHECK(preview_size BETWEEN 0 AND 524288);
--> statement-breakpoint
ALTER TABLE attachments ADD COLUMN dimensions TEXT;
