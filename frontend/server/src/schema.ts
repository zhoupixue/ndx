// Drizzle schema for this space.
//
// One cached snapshot row (id = 1) holding the latest validated dashboard
// payload fetched from the GitHub repo zhoupixue/ndx. The payload is the
// repo's own computed report JSON (plus the aligned SPX overlay and the
// QDII block), stored verbatim as text — metrics are never recomputed here.

import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const snapshots = sqliteTable("snapshots", {
  id: integer("id").primaryKey(),
  payload: text("payload").notNull(),
  reportDate: text("report_date").notNull(),
  fetchedAt: integer("fetched_at", { mode: "timestamp_ms" }).notNull(),
});
