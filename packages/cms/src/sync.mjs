import { createHash } from "node:crypto";
import { CloudClient, scopePath, serviceUrl } from "@crosswindcss/cloud";
import { readSnapshot, validateInventory } from "./snapshot.mjs";

/** Reconcile a complete published inventory with one Cloud environment using a durable SQLite outbox. */
export async function syncContent({
  database,
  apiUrl,
  scope,
  contentToken,
  siteId,
  sources,
  initialSequence = 0,
  fetch,
}) {
  if (
    typeof database !== "string" ||
    !database ||
    database === ":memory:" ||
    !contentToken ||
    !Number.isSafeInteger(initialSequence) ||
    initialSequence < 0
  ) {
    throw new TypeError(
      "A persistent database path, content credential and valid starting sequence are required.",
    );
  }
  validateInventory(scope?.site, siteId, sources);
  const binding = JSON.stringify([serviceUrl(apiUrl), scopePath(scope), siteId]);
  const client = new CloudClient({ apiUrl, scope, token: contentToken, fetch });
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(database);
  try {
    db.exec(`PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS crosswind_outbox (
        id INTEGER PRIMARY KEY CHECK (id = 1), binding TEXT NOT NULL,
        sequence INTEGER NOT NULL, digest TEXT, pending BLOB
      )`);
    db.prepare("INSERT OR IGNORE INTO crosswind_outbox (id, binding, sequence) VALUES (1, ?, ?)").run(
      binding,
      initialSequence,
    );
    const current = db.prepare("SELECT * FROM crosswind_outbox WHERE id = 1");
    const stage = db.prepare(`UPDATE crosswind_outbox SET sequence = ?, digest = ?, pending = ?
      WHERE id = 1 AND sequence = ? AND pending IS NULL`);
    const acknowledge = db.prepare(
      "UPDATE crosswind_outbox SET pending = NULL WHERE id = 1 AND sequence = ?",
    );
    const send = async (bytes, sequence) => {
      await client.pushSnapshot(bytes, sequence);
      acknowledge.run(sequence);
    };
    let delivered = false;
    for (;;) {
      const row = current.get();
      if (row.binding !== binding)
        throw new Error("This outbox belongs to another CMS installation or Crosswind environment.");
      if (row.pending !== null) {
        await send(row.pending, row.sequence);
        delivered = true;
        continue; // Reconcile edits made while this publication was waiting to be retried.
      }
      const sequence = row.sequence + 1;
      const snapshot = await readSnapshot({
        site: scope.site,
        siteId,
        sourceSequence: sequence,
        sources,
      });
      const digest = createHash("sha256").update(JSON.stringify(snapshot.documents)).digest("hex");
      if (digest === row.digest) {
        if (current.get().sequence !== row.sequence) continue;
        return { status: delivered ? "sent" : "unchanged", sequence: row.sequence };
      }
      const bytes = Buffer.from(JSON.stringify(snapshot));
      // If another collector won during the CMS read, discard this view and fetch again.
      if (!stage.run(sequence, digest, bytes, row.sequence).changes) continue;
      await send(bytes, sequence);
      return { status: "sent", sequence };
    }
  } finally {
    db.close();
  }
}
