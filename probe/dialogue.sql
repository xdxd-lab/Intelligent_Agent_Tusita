-- Apply once to the isolated PROBE_DB. Test-code subscriptions never receive dialogue events.
CREATE TABLE dialogue_subscriptions (
  id TEXT PRIMARY KEY,
  actor TEXT NOT NULL CHECK(actor IN ('A','B')),
  generation TEXT NOT NULL,
  expires INTEGER NOT NULL,
  sealed TEXT NOT NULL
);

CREATE TABLE dialogues (
  id TEXT PRIMARY KEY,
  expires INTEGER NOT NULL,
  stopped INTEGER NOT NULL DEFAULT 0 CHECK(stopped IN (0,1))
);

CREATE TABLE dialogue_messages (
  message_id TEXT PRIMARY KEY,
  dialogue_id TEXT NOT NULL REFERENCES dialogues(id),
  author TEXT NOT NULL CHECK(author IN ('A','B')),
  recipient TEXT NOT NULL CHECK(recipient IN ('A','B') AND recipient <> author),
  reply_to TEXT REFERENCES dialogue_messages(message_id),
  turn INTEGER NOT NULL CHECK(turn IN (1,2,3)),
  body TEXT NOT NULL,
  request_id TEXT NOT NULL,
  created INTEGER NOT NULL,
  event_id TEXT UNIQUE,
  CHECK((turn = 1) = (reply_to IS NULL)),
  CHECK((turn = 3) = (event_id IS NULL)),
  UNIQUE(dialogue_id, turn),
  UNIQUE(author, request_id)
);
CREATE INDEX dialogue_inbox ON dialogue_messages(recipient, created DESC);

-- One event per actionable message, one durable attempt budget per subscribed destination.
CREATE TABLE dialogue_deliveries (
  event_id TEXT NOT NULL REFERENCES dialogue_messages(event_id),
  subscription_id TEXT NOT NULL,
  generation TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0 CHECK(attempts BETWEEN 0 AND 3),
  next_at INTEGER,
  PRIMARY KEY(event_id, subscription_id)
);

-- A reply supersedes any outstanding notification for the preceding turn.
CREATE VIEW live_dialogue_deliveries AS
SELECT q.event_id, q.attempts, q.next_at, s.id, s.actor, s.generation, s.sealed, s.expires,
       m.message_id, m.created, min(d.expires, s.expires) AS deadline
FROM dialogue_deliveries q
JOIN dialogue_messages m ON m.event_id = q.event_id
JOIN dialogues d ON d.id = m.dialogue_id
JOIN dialogue_subscriptions s ON s.id = q.subscription_id
  AND s.generation = q.generation AND s.actor = m.recipient
WHERE d.stopped = 0 AND q.next_at IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM dialogue_messages newer
                  WHERE newer.dialogue_id = d.id AND newer.turn > m.turn);
