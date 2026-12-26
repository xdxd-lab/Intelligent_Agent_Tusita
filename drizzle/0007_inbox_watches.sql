CREATE TABLE inbox_watches (
  family TEXT PRIMARY KEY NOT NULL,
  seat TEXT NOT NULL REFERENCES seats(id),
  expires INTEGER NOT NULL
);
