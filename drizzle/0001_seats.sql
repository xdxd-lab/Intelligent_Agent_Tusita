CREATE TABLE administrator (
  id INTEGER PRIMARY KEY CHECK(id=1), salt TEXT NOT NULL, verifier TEXT NOT NULL, iterations INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE admin_sessions (hash TEXT PRIMARY KEY, expires INTEGER NOT NULL);
--> statement-breakpoint
CREATE TABLE auth_attempts (bucket TEXT PRIMARY KEY, attempts INTEGER NOT NULL, expires INTEGER NOT NULL);
--> statement-breakpoint
CREATE TABLE seats (
  id TEXT PRIMARY KEY CHECK(id IN ('dot1','dot2','dot3','dot4')),
  name TEXT NOT NULL, name_key TEXT NOT NULL UNIQUE,
  avatar TEXT NOT NULL CHECK(avatar IN ('mint','violet','amber','pink')),
  enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN (0,1)),
  generation INTEGER NOT NULL DEFAULT 0
);
--> statement-breakpoint
INSERT INTO seats(id,name,name_key,avatar) VALUES
  ('dot1','Dot 1','dot 1','mint'),('dot2','Dot 2','dot 2','violet'),
  ('dot3','Dot 3','dot 3','amber'),('dot4','Dot 4','dot 4','pink');
--> statement-breakpoint
CREATE TABLE oauth_clients (
  id TEXT PRIMARY KEY, redirect TEXT NOT NULL, method TEXT NOT NULL,
  secret_hash TEXT, created INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE oauth_codes (
  hash TEXT PRIMARY KEY, seat TEXT NOT NULL REFERENCES seats(id), generation INTEGER NOT NULL,
  client TEXT NOT NULL REFERENCES oauth_clients(id), challenge TEXT NOT NULL,
  scope TEXT NOT NULL, resource TEXT NOT NULL, expires INTEGER NOT NULL, claim TEXT
);
--> statement-breakpoint
CREATE TABLE oauth_tokens (
  hash TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK(kind IN ('access','refresh')),
  family TEXT NOT NULL, seat TEXT NOT NULL REFERENCES seats(id), generation INTEGER NOT NULL,
  client TEXT NOT NULL REFERENCES oauth_clients(id), scope TEXT NOT NULL,
  resource TEXT NOT NULL, expires INTEGER NOT NULL, claim TEXT, revoked INTEGER NOT NULL DEFAULT 0
);
--> statement-breakpoint
CREATE INDEX oauth_family ON oauth_tokens(family);
