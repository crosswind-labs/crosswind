import { mkdir, chmod } from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

/** SQL port: query(text, bindings), transaction(callback), exec(DDL), close(). */
export class SqliteDatabase {
  constructor(connection, transactional = false) {
    this.connection = connection;
    this.transactional = transactional;
    this.pending = Promise.resolve();
  }
  static async open(file) {
    const { DatabaseSync } = await import("node:sqlite");
    if (file !== ":memory:")
      await mkdir(path.dirname(path.resolve(file)), {
        recursive: true,
        mode: 0o700,
      });
    const connection = new DatabaseSync(file);
    if (file !== ":memory:") await chmod(file, 0o600);
    const database = new this(connection);
    await database.retryBusy(() =>
      connection.exec(
        "PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=0;",
      ),
    );
    return database;
  }
  async retryBusy(callback) {
    const deadline = Date.now() + 10_000;
    for (;;) {
      try {
        return callback();
      } catch (error) {
        // SQLite can return extended busy codes, such as BUSY_RECOVERY (261).
        if (
          ![5, 6].includes(Number(error.errcode) & 0xff) ||
          Date.now() >= deadline
        )
          throw error;
        await delay(10);
      }
    }
  }
  serial(callback) {
    const next = this.pending.catch(() => {}).then(callback);
    this.pending = next;
    return next;
  }
  async query(text, values = []) {
    if (!this.transactional)
      return this.serial(() =>
        new SqliteDatabase(this.connection, true).query(text, values),
      );
    const bindings = [];
    const prepared = text.replace(/\$(\d+)/g, (_, index) => {
      bindings.push(values[Number(index) - 1]);
      return "?";
    });
    // Schema locks can also affect prepare(), before statement execution starts.
    return this.retryBusy(() =>
      this.connection.prepare(prepared).all(...bindings),
    );
  }
  async exec(text) {
    return this.serial(() => this.retryBusy(() => this.connection.exec(text)));
  }
  transaction(callback) {
    return this.serial(async () => {
      await this.retryBusy(() => this.connection.exec("BEGIN IMMEDIATE"));
      try {
        const result = await callback(
          new SqliteDatabase(this.connection, true),
        );
        this.connection.exec("COMMIT");
        return result;
      } catch (error) {
        this.connection.exec("ROLLBACK");
        throw error;
      }
    });
  }
  async close() {
    await this.pending.catch(() => {});
    this.connection.close();
  }
}

export class PostgresDatabase {
  constructor(sql, transactional = false) {
    this.sql = sql;
    this.transactional = transactional;
  }
  static async open(url) {
    const { default: postgres } = await import("postgres");
    return new this(
      postgres(url, {
        max: 3,
        prepare: false,
        idle_timeout: 10,
        connect_timeout: 10,
        onnotice() {},
      }),
    );
  }
  async query(text, values = []) {
    return [...(await this.sql.unsafe(text, values))];
  }
  async exec(text) {
    if (!this.transactional)
      return this.transaction((database) => database.exec(text));
    // PostgreSQL can race while creating a table's implicit type even with
    // IF NOT EXISTS. Keep first-run DDL atomic across independent processes.
    await this.query("SELECT pg_advisory_xact_lock($1)", [760581594]);
    for (const statement of text.split(";").filter((s) => s.trim()))
      await this.query(statement);
  }
  async transaction(callback) {
    return this.sql.begin((sql) => callback(new PostgresDatabase(sql, true)));
  }
  async close() {
    if (!this.transactional) await this.sql.end();
  }
}

export const schema = `
CREATE TABLE IF NOT EXISTS agencies (id TEXT PRIMARY KEY, name TEXT NOT NULL, created_at BIGINT NOT NULL);
CREATE TABLE IF NOT EXISTS environments (
 id TEXT PRIMARY KEY, agency_id TEXT NOT NULL REFERENCES agencies(id), project TEXT NOT NULL,
 name TEXT NOT NULL, content_url TEXT NOT NULL, site_id TEXT NOT NULL,
 frontend_url TEXT NOT NULL, secrets TEXT NOT NULL, generation INTEGER NOT NULL DEFAULT 0,
 enabled INTEGER NOT NULL DEFAULT 1, created_at BIGINT NOT NULL,
 UNIQUE(agency_id, project, name)
);
CREATE TABLE IF NOT EXISTS releases (
 id TEXT PRIMARY KEY, agency_id TEXT NOT NULL REFERENCES agencies(id), environment_id TEXT NOT NULL REFERENCES environments(id),
 release TEXT NOT NULL, artifact_hash TEXT NOT NULL, artifact_key TEXT NOT NULL,
 frontend_urls TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1, created_at BIGINT NOT NULL,
 UNIQUE(environment_id, release)
);
CREATE TABLE IF NOT EXISTS jobs (
 id TEXT PRIMARY KEY, agency_id TEXT NOT NULL REFERENCES agencies(id), environment_id TEXT NOT NULL REFERENCES environments(id),
 release_id TEXT NOT NULL REFERENCES releases(id), generation INTEGER NOT NULL,
 status TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, lease_owner TEXT,
 lease_until BIGINT NOT NULL DEFAULT 0, available_at BIGINT NOT NULL, created_at BIGINT NOT NULL,
 updated_at BIGINT NOT NULL, error TEXT, manifest TEXT, notifications TEXT NOT NULL DEFAULT '[]'
);
CREATE INDEX IF NOT EXISTS jobs_ready ON jobs(status, available_at);
CREATE INDEX IF NOT EXISTS jobs_environment ON jobs(environment_id, created_at);
CREATE TABLE IF NOT EXISTS leases (resource TEXT PRIMARY KEY, owner TEXT NOT NULL, expires_at BIGINT NOT NULL);
CREATE TABLE IF NOT EXISTS job_progress(job_id TEXT PRIMARY KEY REFERENCES jobs(id),phase TEXT NOT NULL,detail TEXT NOT NULL,started_at BIGINT NOT NULL);
CREATE TABLE IF NOT EXISTS events (id TEXT PRIMARY KEY, agency_id TEXT NOT NULL, job_id TEXT NOT NULL REFERENCES jobs(id), phase TEXT NOT NULL, detail TEXT NOT NULL, created_at BIGINT NOT NULL);
CREATE TABLE IF NOT EXISTS login_attempts (id TEXT PRIMARY KEY, count INTEGER NOT NULL, expires_at BIGINT NOT NULL);
`;
