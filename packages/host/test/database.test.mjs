import test from "node:test";
import assert from "node:assert/strict";
import { SqliteDatabase } from "../src/database.mjs";
import { randomUUID } from "node:crypto";

for (const Database of [SqliteDatabase]) {
  test(`${Database.name}: independent queries do not join another caller's transaction`, async (t) => {
    const database = await Database.open(":memory:");
    t.after(() => database.close());
    await database.exec("CREATE TABLE records(id TEXT PRIMARY KEY)");
    const entered = Promise.withResolvers(),
      release = Promise.withResolvers();
    const transaction = database.transaction(async (db) => {
      await db.query("INSERT INTO records(id) VALUES($1)", ["rolled-back"]);
      entered.resolve();
      await release.promise;
      throw new Error("rollback");
    });
    await entered.promise;
    const outside = database.query("INSERT INTO records(id) VALUES($1)", [
      "outside",
    ]);
    release.resolve();
    await assert.rejects(transaction, /rollback/);
    await outside;
    assert.deepEqual(
      (await database.query("SELECT id FROM records")).map((row) => row.id),
      ["outside"],
    );
  });
}

test(
  "Postgres: independent first-start migrations are serialized and atomic",
  {
    skip: !process.env.CROSSWIND_TEST_POSTGRES,
  },
  async (t) => {
    const { PostgresDatabase } = await import("../src/database.mjs");
    const one = await PostgresDatabase.open(
      process.env.CROSSWIND_TEST_POSTGRES,
    );
    const two = await PostgresDatabase.open(
      process.env.CROSSWIND_TEST_POSTGRES,
    );
    const table = `migration_${randomUUID().replaceAll("-", "")}`;
    t.after(async () => {
      await one.exec(
        `DROP TABLE IF EXISTS ${table}; DROP TABLE IF EXISTS ${table}_rollback`,
      );
      await one.close();
      await two.close();
    });
    const schema = `CREATE TABLE IF NOT EXISTS ${table}(id TEXT PRIMARY KEY); CREATE INDEX IF NOT EXISTS ${table}_id ON ${table}(id)`;
    await Promise.all([one.exec(schema), two.exec(schema)]);
    await one.query(`INSERT INTO ${table}(id) VALUES($1)`, ["saved"]);
    assert.equal((await two.query(`SELECT id FROM ${table}`))[0].id, "saved");
    await assert.rejects(
      one.exec(`CREATE TABLE ${table}_rollback(id TEXT); INVALID SQL`),
    );
    assert.equal(
      (
        await two.query("SELECT to_regclass($1) AS name", [`${table}_rollback`])
      )[0].name,
      null,
    );
  },
);

for (const Database of [SqliteDatabase]) {
  test(`${Database.name}: query preparation waits for another connection's schema lock`, async (t) => {
    const { DatabaseSync } = await import("node:sqlite");
    const { mkdtemp, rm } = await import("node:fs/promises");
    const path = await import("node:path"),
      os = await import("node:os");
    const directory = await mkdtemp(
      path.join(os.tmpdir(), "cloak-sqlite-schema-"),
    );
    const file = path.join(directory, "history.sqlite"),
      writer = new DatabaseSync(file),
      reader = new Database(new DatabaseSync(file));
    let timer;
    t.after(async () => {
      clearTimeout(timer);
      try {
        writer.exec("ROLLBACK");
      } catch {}
      writer.close();
      await reader.close();
      await rm(directory, { recursive: true, force: true });
    });
    writer.exec(
      "CREATE TABLE records(id TEXT); INSERT INTO records VALUES('saved'); BEGIN EXCLUSIVE; CREATE INDEX records_id ON records(id);",
    );
    timer = setTimeout(() => writer.exec("COMMIT"), 30);
    assert.equal(
      (await reader.query("SELECT id FROM records WHERE id=$1", ["saved"]))[0]
        .id,
      "saved",
    );
  });
}

for (const Database of [SqliteDatabase]) {
  test(`${Database.name}: WAL recovery busy codes retry without masking other errors`, async (t) => {
    const database = await Database.open(":memory:");
    t.after(() => database.close());
    let recovering = true;
    assert.equal(
      await database.retryBusy(() => {
        if (recovering) {
          recovering = false;
          throw Object.assign(new Error("database is locked"), {
            errcode: 261,
          });
        }
        return "opened";
      }),
      "opened",
    );
    await assert.rejects(
      database.retryBusy(() => {
        throw Object.assign(new Error("invalid schema"), { errcode: 1 });
      }),
      /invalid schema/,
    );
  });
}
