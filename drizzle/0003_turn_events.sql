CREATE TABLE turn_verifications (
  id TEXT PRIMARY KEY, claim TEXT NOT NULL, expires INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX turn_family ON turn_subscriptions(family);
--> statement-breakpoint
CREATE INDEX turn_cleanup ON turn_outbox(run);
