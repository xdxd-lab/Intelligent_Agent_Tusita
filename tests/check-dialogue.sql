-- Fail Wrangler smoke if the migration skipped or truncated either trigger.
CREATE TABLE required_triggers (total INTEGER CHECK(total = 2));
INSERT INTO required_triggers SELECT count(*) FROM sqlite_master
  WHERE type='trigger' AND name IN ('cancel_seat','discard_old_turn');
