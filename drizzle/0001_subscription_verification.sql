ALTER TABLE subscriptions ADD COLUMN generation TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE subscriptions ADD COLUMN pending_token TEXT;
--> statement-breakpoint
ALTER TABLE subscriptions ADD COLUMN pending_until INTEGER NOT NULL DEFAULT 0;
