-- Allow a total of 100. SQLite cannot change a CHECK, so rebuild the table and the queue that references it.
DROP TRIGGER cancel_seat;
--> statement-breakpoint
DROP TRIGGER discard_old_turn;
--> statement-breakpoint
CREATE TABLE next_dialogues (
  run INTEGER PRIMARY KEY REFERENCES messages(id), room TEXT NOT NULL REFERENCES rooms(id),
  last INTEGER NOT NULL REFERENCES messages(id), seat TEXT REFERENCES seats(id),
  steps INTEGER NOT NULL DEFAULT 0 CHECK(steps BETWEEN 0 AND total),
  total INTEGER NOT NULL CHECK(total IN (1,3,6,10,20,100)), started INTEGER NOT NULL,
  deadline INTEGER NOT NULL, reason TEXT, CHECK((seat IS NULL)=(reason IS NOT NULL))
);
--> statement-breakpoint
INSERT INTO next_dialogues(run,room,last,seat,steps,total,started,deadline,reason)
  SELECT run,room,last,seat,steps,total,started,deadline,reason FROM dialogues;
--> statement-breakpoint
CREATE TABLE next_outbox (
  event TEXT PRIMARY KEY, subscription TEXT NOT NULL REFERENCES turn_subscriptions(id) ON DELETE CASCADE,
  run INTEGER NOT NULL REFERENCES next_dialogues(run), message INTEGER NOT NULL, created INTEGER NOT NULL,
  due INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, lease TEXT, UNIQUE(subscription,run,message)
);
--> statement-breakpoint
INSERT INTO next_outbox(event,subscription,run,message,created,due,attempts,lease)
  SELECT event,subscription,run,message,created,due,attempts,lease FROM turn_outbox;
--> statement-breakpoint
DROP TABLE turn_outbox;
--> statement-breakpoint
DROP TABLE dialogues;
--> statement-breakpoint
ALTER TABLE next_dialogues RENAME TO dialogues;
--> statement-breakpoint
ALTER TABLE next_outbox RENAME TO turn_outbox;
--> statement-breakpoint
CREATE UNIQUE INDEX active_dialogue ON dialogues(room) WHERE seat IS NOT NULL;
--> statement-breakpoint
CREATE INDEX room_dialogues ON dialogues(room,run DESC);
--> statement-breakpoint
CREATE INDEX turn_due ON turn_outbox(due);
--> statement-breakpoint
CREATE INDEX turn_cleanup ON turn_outbox(run);
--> statement-breakpoint
-- Keep whitespace before CASE so Wrangler tracks its END separately from the trigger END.
CREATE TRIGGER cancel_seat AFTER UPDATE OF enabled,generation ON seats
WHEN NEW.enabled=0 OR NEW.generation<>OLD.generation BEGIN
  UPDATE dialogues SET seat=NULL,reason = CASE WHEN NEW.enabled=0 THEN '輪到的席位已停用' ELSE '輪到的席位已撤銷授權' END
    WHERE seat=NEW.id;
  DELETE FROM turn_subscriptions WHERE seat=NEW.id;
END;
--> statement-breakpoint
CREATE TRIGGER discard_old_turn AFTER UPDATE OF last,seat ON dialogues BEGIN
  DELETE FROM turn_outbox WHERE run=NEW.run AND (NEW.seat IS NULL OR message<>NEW.last);
END;
