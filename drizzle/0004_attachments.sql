CREATE TABLE attachments (
  id TEXT PRIMARY KEY, owner TEXT NOT NULL, name TEXT NOT NULL, mime TEXT NOT NULL,
  size INTEGER NOT NULL CHECK(size BETWEEN 1 AND 4194304), created INTEGER NOT NULL,
  message INTEGER REFERENCES messages(id), position INTEGER CHECK(position BETWEEN 0 AND 3),
  CHECK((message IS NULL)=(position IS NULL)), UNIQUE(message,position)
);
--> statement-breakpoint
CREATE INDEX attachment_expiry ON attachments(created) WHERE message IS NULL;
--> statement-breakpoint
CREATE TABLE attachment_chunks (
  file TEXT NOT NULL REFERENCES attachments(id) ON DELETE CASCADE,
  part INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY(file,part)
);
