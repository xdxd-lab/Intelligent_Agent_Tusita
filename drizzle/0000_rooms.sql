CREATE TABLE rooms (id TEXT PRIMARY KEY, label TEXT NOT NULL UNIQUE, created INTEGER NOT NULL, run TEXT DEFAULT '', until_at INTEGER DEFAULT 0, steps INTEGER DEFAULT 0, total INTEGER DEFAULT 0);
--> statement-breakpoint
CREATE TABLE messages (id INTEGER PRIMARY KEY AUTOINCREMENT, room TEXT NOT NULL REFERENCES rooms(id), author TEXT NOT NULL, body TEXT NOT NULL, sent INTEGER NOT NULL, event TEXT NOT NULL UNIQUE);
--> statement-breakpoint
CREATE INDEX room_index ON messages(room,id);
--> statement-breakpoint
CREATE TABLE subscriptions (id TEXT PRIMARY KEY, room TEXT NOT NULL REFERENCES rooms(id), owner TEXT NOT NULL, url TEXT NOT NULL, secret TEXT NOT NULL, expiry INTEGER NOT NULL);
