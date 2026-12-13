-- Only for the isolated PROBE_DB. A single room is implicit.
CREATE TABLE probe_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  actor TEXT NOT NULL CHECK (actor IN ('A', 'B')),
  code TEXT NOT NULL CHECK (length(code) = 13 AND substr(code, 1, 5) = 'TEST-'
    AND substr(code, 6) NOT GLOB '*[^0-9A-F]*'),
  request_id TEXT NOT NULL CHECK (length(request_id) BETWEEN 1 AND 80),
  UNIQUE (actor, request_id)
);
