CREATE TABLE IF NOT EXISTS probe_subscriptions (
  id TEXT PRIMARY KEY,
  actor TEXT NOT NULL CHECK(actor IN ('A','B')),
  generation TEXT NOT NULL,
  expires INTEGER NOT NULL,
  sealed TEXT NOT NULL
);
