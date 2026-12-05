DROP TABLE entries;
--> statement-breakpoint
CREATE TABLE snapshots (
  id INTEGER PRIMARY KEY,
  payload TEXT NOT NULL,
  report_date TEXT NOT NULL,
  fetched_at INTEGER NOT NULL
);
