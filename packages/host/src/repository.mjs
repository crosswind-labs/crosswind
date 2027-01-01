import { randomUUID } from "node:crypto";
import { schema } from "./database.mjs";
import { endpoint, identifier, siteIdentifier } from "./security.mjs";

function enabledFlag(value, fallback) {
  if (value === undefined) return fallback;
  if (typeof value !== "boolean")
    throw new TypeError("enabled must be a boolean.");
  return Number(value);
}

export function compilerSlots(value) {
  if (!Number.isInteger(value) || value < 1 || value > 32)
    throw new Error("Compiler slots must be 1–32.");
  return value;
}

function inventoryOption(value) {
  if (value === undefined) return {};
  if (typeof value !== "boolean") throw new TypeError("wordpressInventory must be a boolean.");
  return { wordpressInventory: value };
}

const parseJob = (row) =>
  row && {
    ...row,
    manifest: row.manifest ? JSON.parse(row.manifest) : null,
    notifications: JSON.parse(row.notifications),
  };
export class PlatformRepository {
  #storageDrivers;
  constructor(
    database,
    vault,
    {
      local = false,
      slots = 1,
      leaseMs = 240_000,
      clock = Date.now,
      storageDrivers = ["local", "r2", "s3"],
    } = {},
  ) {
    Object.assign(this, { database, vault, local, slots, leaseMs, clock });
    this.#storageDrivers = new Set(storageDrivers.map(identifier));
    compilerSlots(slots);
    if (!Number.isSafeInteger(leaseMs) || leaseMs < 1000)
      throw new Error("Compiler leases must last at least one second.");
  }
  static make(...args) {
    return new this(...args);
  }
  async migrate() {
    await this.database.exec(schema);
  }
  async addAgency({ id, name }) {
    await this.database.query(
      "INSERT INTO agencies(id,name,created_at) VALUES($1,$2,$3) ON CONFLICT(id) DO NOTHING RETURNING id",
      [identifier(id), String(name).slice(0, 120), this.clock()],
    );
  }
  async agency(id) {
    return (
      await this.database.query("SELECT * FROM agencies WHERE id=$1", [id])
    )[0];
  }
  async environment(agency, id, { secrets = false } = {}) {
    const row = (
      await this.database.query(
        "SELECT * FROM environments WHERE agency_id=$1 AND id=$2",
        [agency, id],
      )
    )[0];
    if (!row) throw new Error("Environment not found.");
    const { secrets: encrypted, ...publicRow } = row;
    return secrets
      ? { ...publicRow, credentials: this.vault.open(encrypted) }
      : publicRow;
  }
  async environments(agency) {
    return this.database.query(
      "SELECT id,agency_id,project,name,content_url,site_id,frontend_url,generation,enabled,created_at FROM environments WHERE agency_id=$1 ORDER BY project,name",
      [agency],
    );
  }
  async addEnvironment(agency, value) {
    const {
      id,
      project,
      name,
      contentUrl,
      siteId,
      frontendUrl,
      token,
      storage,
    } = value;
    if (typeof token !== "string" || token.length < 24)
      throw new Error(
        "A site ID and a token of at least 24 characters are required.",
      );
    if (
      !storage ||
      !this.#storageDrivers.has(storage.driver) ||
      (!this.local && storage.driver === "local")
    )
      throw new Error("Configure an available asset storage driver.");
    const credentials = this.vault.seal({
      token,
      storage,
      ...inventoryOption(value.wordpressInventory),
      ...(this.local && value.contentHeaders
        ? { contentHeaders: value.contentHeaders }
        : {}),
    });
    await this.database.query(
      "INSERT INTO environments(id,agency_id,project,name,content_url,site_id,frontend_url,secrets,created_at,enabled) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id",
      [
        identifier(id),
        agency,
        identifier(project),
        identifier(name),
        endpoint(contentUrl, this),
        siteIdentifier(siteId),
        endpoint(frontendUrl, this),
        credentials,
        this.clock(),
        enabledFlag(value.enabled, 1),
      ],
    );
    return this.environment(agency, id);
  }
  async addRelease(agency, environmentId, value) {
    await this.environment(agency, environmentId);
    identifier(value.release);
    if (!/^[a-f0-9]{64}$/.test(value.artifactHash))
      throw new Error("Invalid compiler package digest.");
    // Only trusted registration can opt out of notifications with an explicit [].
    const urls = [
      ...new Set(value.frontendUrls.map((url) => endpoint(url, this))),
    ];
    if (urls.length > 10)
      throw new Error("Configure at most ten frontend notification URLs.");
    const id = randomUUID();
    const rows = await this.database.query(
      `INSERT INTO releases(id,agency_id,environment_id,release,artifact_hash,artifact_key,frontend_urls,created_at)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT(environment_id,release) DO NOTHING RETURNING id`,
      [
        id,
        agency,
        environmentId,
        value.release,
        value.artifactHash,
        value.artifactKey,
        JSON.stringify(urls),
        this.clock(),
      ],
    );
    const release = (
      await this.database.query(
        "SELECT * FROM releases WHERE agency_id=$1 AND environment_id=$2 AND release=$3",
        [agency, environmentId, value.release],
      )
    )[0];
    if (
      release.artifact_hash !== value.artifactHash ||
      release.frontend_urls !== JSON.stringify(urls)
    )
      throw new Error(
        "A release is immutable. Use a new release identifier for changed inputs.",
      );
    // Registering a retired release again is a rollback. It becomes the newest
    // release, so automatic retirement treats the releases after it as superseded.
    if (!rows.length && !release.active) {
      const now = this.clock();
      await this.database.query(
        "UPDATE releases SET active=1,created_at=$1 WHERE id=$2 RETURNING id",
        [now, release.id],
      );
      return {
        ...release,
        active: 1,
        created_at: now,
        created: false,
        reactivated: true,
      };
    }
    return { ...release, created: rows.length > 0, reactivated: false };
  }
  /**
   * Retire older active releases whose frontends now serve `release`. Each URL
   * accepted the newer release, so none of them can still serve an older one.
   */
  async retireSuperseded(agency, release) {
    const urls = new Set(JSON.parse(release.frontend_urls));
    if (!urls.size) return [];
    const older = (
      await this.database.query(
        "SELECT * FROM releases WHERE agency_id=$1 AND environment_id=$2 AND active=1 AND id<>$3 AND created_at<$4",
        [agency, release.environment_id, release.id, release.created_at],
      )
    ).filter((row) => {
      const prior = JSON.parse(row.frontend_urls);
      return prior.length && prior.every((url) => urls.has(url));
    });
    for (const row of older)
      await this.database.query(
        "UPDATE releases SET active=0 WHERE id=$1 AND active=1 RETURNING id",
        [row.id],
      );
    return older.map((row) => row.release);
  }
  /** Create or update an environment from declarative configuration. */
  async saveEnvironment(agency, value) {
    const existing = (
      await this.database.query(
        "SELECT id FROM environments WHERE agency_id=$1 AND id=$2",
        [agency, value.id],
      )
    )[0];
    if (!existing) return this.addEnvironment(agency, value);
    const current = await this.environment(agency, value.id, { secrets: true });
    if (current.project !== value.project || current.name !== value.name)
      throw new Error("An environment's project and name cannot change.");
    const storage = value.storage ?? current.credentials.storage;
    const token = value.token ?? current.credentials.token;
    if (typeof token !== "string" || token.length < 24)
      throw new Error(
        "A site ID and a token of at least 24 characters are required.",
      );
    if (
      !this.#storageDrivers.has(storage.driver) ||
      (!this.local && storage.driver === "local")
    )
      throw new Error("Configure an available asset storage driver.");
    await this.database.query(
      "UPDATE environments SET content_url=$1,site_id=$2,frontend_url=$3,secrets=$4,enabled=COALESCE($5,enabled) WHERE agency_id=$6 AND id=$7 RETURNING id",
      [
        endpoint(value.contentUrl, this),
        siteIdentifier(value.siteId),
        endpoint(value.frontendUrl, this),
        this.vault.seal({ ...current.credentials, token, storage, ...inventoryOption(value.wordpressInventory) }),
        enabledFlag(value.enabled, null),
        agency,
        value.id,
      ],
    );
    return this.environment(agency, value.id);
  }
  async configureStorage(agency, id, storage) {
    if (
      !storage ||
      !this.#storageDrivers.has(storage.driver) ||
      (!this.local && storage.driver === "local")
    )
      throw new Error("Invalid storage driver.");
    const environment = await this.environment(agency, id, { secrets: true });
    await this.database.query(
      "UPDATE environments SET secrets=$1 WHERE agency_id=$2 AND id=$3 RETURNING id",
      [this.vault.seal({ ...environment.credentials, storage }), agency, id],
    );
  }
  async releases(agency) {
    return this.database.query(
      "SELECT * FROM releases WHERE agency_id=$1 ORDER BY created_at DESC",
      [agency],
    );
  }
  async setReleaseFrontends(
    agency,
    environmentId,
    releaseId,
    urls,
    { replace = false } = {},
  ) {
    const release = (await this.releases(agency)).find(
      (row) =>
        row.environment_id === environmentId && row.release === releaseId,
    );
    if (!release) throw new Error("Release not found.");
    const current = JSON.parse(release.frontend_urls);
    const extra = urls.map((url) => endpoint(url, this));
    const next = [...new Set(replace ? extra : [...current, ...extra])];
    if (!next.length || next.length > 10)
      throw new Error("Configure one to ten frontend notification URLs.");
    await this.database.query(
      "UPDATE releases SET frontend_urls=$1 WHERE agency_id=$2 AND id=$3 RETURNING id",
      [JSON.stringify(next), agency, release.id],
    );
    return next;
  }
  async setReleaseActive(agency, id, active) {
    const rows = await this.database.query(
      "UPDATE releases SET active=$1 WHERE agency_id=$2 AND id=$3 RETURNING id",
      [active ? 1 : 0, agency, id],
    );
    if (!rows.length) throw new Error("Release not found.");
  }
  async event(database, agency, job, phase, detail) {
    await database.query(
      "INSERT INTO events(id,agency_id,job_id,phase,detail,created_at) VALUES($1,$2,$3,$4,$5,$6) RETURNING id",
      [
        randomUUID(),
        agency,
        job,
        phase,
        String(detail).slice(0, 2000),
        this.clock(),
      ],
    );
  }
  async recordEvent(agency, job, phase, detail) {
    return this.event(this.database, agency, job, phase, detail);
  }
  async enqueue(agency, environmentId) {
    return this.database.transaction(async (db) => {
      const env = (
        await db.query(
          "UPDATE environments SET generation=generation+1 WHERE agency_id=$1 AND id=$2 AND enabled=1 RETURNING *",
          [agency, environmentId],
        )
      )[0];
      if (!env) throw new Error("Environment not found or disabled.");
      const releases = await db.query(
        "SELECT * FROM releases WHERE agency_id=$1 AND environment_id=$2 AND active=1",
        [agency, environmentId],
      );
      if (!releases.length)
        throw new Error(
          "Register an active compiler release before accepting content updates.",
        );
      const ids = [];
      for (const release of releases) {
        const existing = (
          await db.query(
            "SELECT id FROM jobs WHERE release_id=$1 AND status='queued' ORDER BY created_at LIMIT 1",
            [release.id],
          )
        )[0];
        const now = this.clock();
        if (existing) {
          await db.query(
            "UPDATE jobs SET generation=$1,available_at=$2,updated_at=$3,attempts=0,error=NULL,manifest=NULL,notifications='[]' WHERE id=$4 RETURNING id",
            [env.generation, now, now, existing.id],
          );
          ids.push(existing.id);
        } else {
          const id = randomUUID();
          await db.query(
            "INSERT INTO jobs(id,agency_id,environment_id,release_id,generation,status,available_at,created_at,updated_at) VALUES($1,$2,$3,$4,$5,'queued',$6,$7,$8) RETURNING id",
            [
              id,
              agency,
              environmentId,
              release.id,
              env.generation,
              now,
              now,
              now,
            ],
          );
          await this.event(
            db,
            agency,
            id,
            "queued",
            "Content update accepted.",
          );
          ids.push(id);
        }
      }
      return ids;
    });
  }
  async ready(limit = 50) {
    return this.database.query(
      "SELECT id,environment_id FROM jobs WHERE (status='queued' AND available_at<=$1) OR (status='running' AND lease_until<=$2) ORDER BY updated_at LIMIT $3",
      [this.clock(), this.clock(), limit],
    );
  }
  async claim(id) {
    return this.database.transaction(async (db) => {
      const now = this.clock();
      const job = parseJob(
        (await db.query("SELECT * FROM jobs WHERE id=$1", [id]))[0],
      );
      if (!job || ["succeeded", "failed", "superseded"].includes(job.status))
        return { state: "done" };
      if (
        Number(job.available_at) > now ||
        (job.status === "running" && Number(job.lease_until) > now)
      )
        return { state: "busy" };
      const env = (
        await db.query("SELECT * FROM environments WHERE id=$1", [
          job.environment_id,
        ])
      )[0];
      const release = (
        await db.query("SELECT * FROM releases WHERE id=$1", [job.release_id])
      )[0];
      if (
        env.generation !== job.generation ||
        !release.active ||
        !env.enabled
      ) {
        await db.query(
          "UPDATE jobs SET status='superseded',updated_at=$1 WHERE id=$2 RETURNING id",
          [now, id],
        );
        return { state: "done" };
      }
      const owner = randomUUID();
      const expires = now + this.leaseMs;
      const acquire = async (resource) =>
        (
          await db.query(
            `INSERT INTO leases(resource,owner,expires_at) VALUES($1,$2,$3)
        ON CONFLICT(resource) DO UPDATE SET owner=excluded.owner,expires_at=excluded.expires_at WHERE leases.expires_at<=$4 RETURNING resource`,
            [resource, owner, expires, now],
          )
        ).length > 0;
      let slot;
      for (let index = 0; index < this.slots; index++)
        if (await acquire(`compiler:${index}`)) {
          slot = index;
          break;
        }
      if (slot === undefined) return { state: "busy" };
      if (!(await acquire(`environment:${env.id}`))) {
        await db.query("DELETE FROM leases WHERE owner=$1 RETURNING resource", [
          owner,
        ]);
        return { state: "busy" };
      }
      const claimed = await db.query(
        "UPDATE jobs SET status='running',attempts=attempts+1,lease_owner=$1,lease_until=$2,updated_at=$3 WHERE id=$4 AND available_at<=$3 AND (status='queued' OR (status='running' AND lease_until<=$3)) RETURNING id",
        [owner, expires, now, id],
      );
      if (!claimed.length) {
        await db.query("DELETE FROM leases WHERE owner=$1 RETURNING resource", [
          owner,
        ]);
        return { state: "busy" };
      }
      await this.event(
        db,
        job.agency_id,
        id,
        "started",
        "Compiler slot acquired.",
      );
      return {
        state: "claimed",
        owner,
        job: { ...job, attempts: job.attempts + 1 },
        environment: {
          ...env,
          credentials: this.vault.open(env.secrets),
          secrets: undefined,
        },
        release,
      };
    });
  }
  async assertCurrent(id, owner) {
    const row = (
      await this.database.query(
        `SELECT j.generation,e.generation AS current_generation,e.enabled,r.active FROM jobs j JOIN environments e ON e.id=j.environment_id JOIN releases r ON r.id=j.release_id
      WHERE j.id=$1 AND j.lease_owner=$2 AND j.status='running' AND j.lease_until>$3`,
        [id, owner, this.clock()],
      )
    )[0];
    if (!row) throw new LeaseLostError();
    if (
      row.generation !== row.current_generation ||
      !row.active ||
      !row.enabled
    )
      throw new SupersededError();
  }
  async progress(claim, phase, detail) {
    await this.assertCurrent(claim.job.id, claim.owner);
    await this.database.transaction(async (db) => {
      const now = this.clock();
      const owned = await db.query(
        "UPDATE jobs SET updated_at=$1 WHERE id=$2 AND lease_owner=$3 AND status='running' AND lease_until>$1 RETURNING id",
        [now, claim.job.id, claim.owner],
      );
      if (!owned.length) throw new LeaseLostError();
      await db.query(
        "INSERT INTO job_progress(job_id,phase,detail,started_at) VALUES($1,$2,$3,$4) ON CONFLICT(job_id) DO UPDATE SET phase=excluded.phase,detail=excluded.detail,started_at=excluded.started_at RETURNING job_id",
        [claim.job.id, phase, detail, now],
      );
      await this.event(db, claim.job.agency_id, claim.job.id, phase, detail);
    });
  }
  async renew(id, owner) {
    await this.database.transaction(async (db) => {
      const now = this.clock();
      const rows = await db.query(
        "UPDATE jobs SET lease_until=$1 WHERE id=$2 AND lease_owner=$3 AND status='running' AND lease_until>$4 RETURNING id",
        [now + this.leaseMs, id, owner, now],
      );
      if (!rows.length) throw new LeaseLostError();
      await db.query(
        "UPDATE leases SET expires_at=$1 WHERE owner=$2 RETURNING resource",
        [now + this.leaseMs, owner],
      );
    });
  }
  async checkpoint(id, owner, manifest, notifications = []) {
    await this.assertCurrent(id, owner);
    const rows = await this.database.query(
      `UPDATE jobs SET manifest=$1,notifications=$2,updated_at=$3 WHERE id=$4 AND lease_owner=$5 AND status='running' AND lease_until>$3
       AND EXISTS (SELECT 1 FROM environments e WHERE e.id=jobs.environment_id AND e.enabled=1 AND e.generation=jobs.generation)
       AND EXISTS (SELECT 1 FROM releases r WHERE r.id=jobs.release_id AND r.active=1) RETURNING id`,
      [
        JSON.stringify(manifest),
        JSON.stringify(notifications),
        this.clock(),
        id,
        owner,
      ],
    );
    if (!rows.length) throw new SupersededError();
  }
  async finish(claim, status, error = null) {
    return this.database.transaction(async (db) => {
      const now = this.clock();
      const available = now + Math.min(300_000, 1000 * 2 ** claim.job.attempts);
      const rows = await db.query(
        `UPDATE jobs SET status=$1,error=$2,available_at=$3,lease_until=0,lease_owner=NULL,updated_at=$4 WHERE id=$5 AND lease_owner=$6
         AND ($1<>'succeeded' OR (status='running' AND lease_until>$4
         AND EXISTS (SELECT 1 FROM environments e WHERE e.id=jobs.environment_id AND e.enabled=1 AND e.generation=jobs.generation)
         AND EXISTS (SELECT 1 FROM releases r WHERE r.id=jobs.release_id AND r.active=1))) RETURNING id`,
        [
          status,
          error,
          status === "queued" ? available : now,
          now,
          claim.job.id,
          claim.owner,
        ],
      );
      if (status === "succeeded" && !rows.length) throw new SupersededError();
      await db.query("DELETE FROM leases WHERE owner=$1 RETURNING resource", [
        claim.owner,
      ]);
      if (rows.length)
        await this.event(
          db,
          claim.job.agency_id,
          claim.job.id,
          status,
          error ?? "Publication complete.",
        );
    });
  }
  /** Release ownership while waiting for deployment or restarting the worker. */
  async defer(claim, delayMs, detail) {
    return this.database.transaction(async (db) => {
      const now = this.clock();
      const rows = await db.query(
        "UPDATE jobs SET status='queued',attempts=0,error=$1,available_at=$2,lease_until=0,lease_owner=NULL,updated_at=$3 WHERE id=$4 AND lease_owner=$5 AND status='running' RETURNING id",
        [detail, now + delayMs, now, claim.job.id, claim.owner],
      );
      await db.query("DELETE FROM leases WHERE owner=$1 RETURNING resource", [
        claim.owner,
      ]);
      if (!rows.length) throw new LeaseLostError();
      await this.event(
        db,
        claim.job.agency_id,
        claim.job.id,
        "waiting",
        detail,
      );
    });
  }
  async publishedAt(id) {
    const row = (
      await this.database.query(
        "SELECT MAX(created_at) AS at FROM events WHERE job_id=$1 AND phase='published'",
        [id],
      )
    )[0];
    return row?.at == null ? null : Number(row.at);
  }
  async retry(agency, id) {
    const row = (
      await this.database.query(
        "SELECT * FROM jobs WHERE agency_id=$1 AND id=$2 AND status IN ('failed','superseded')",
        [agency, id],
      )
    )[0];
    if (!row) throw new Error("This job cannot be retried.");
    if (row.manifest) {
      // Resume this job's checkpoint. An older delivery must never displace a new edit.
      await this.database.transaction(async (db) => {
        const changed = await db.query(
          `UPDATE jobs SET status='queued',attempts=0,error=NULL,available_at=$1,updated_at=$1
           WHERE id=$2 AND agency_id=$3 AND status='failed' AND manifest IS NOT NULL
           AND EXISTS (SELECT 1 FROM environments e WHERE e.id=jobs.environment_id AND e.enabled=1 AND e.generation=jobs.generation)
           AND EXISTS (SELECT 1 FROM releases r WHERE r.id=jobs.release_id AND r.active=1) RETURNING id`,
          [this.clock(), id, agency],
        );
        if (!changed.length)
          throw new Error("Only the current failed delivery can be retried.");
        await this.event(
          db,
          agency,
          id,
          "queued",
          "Retry outstanding frontend notifications.",
        );
      });
      return [id];
    }
    return this.enqueue(agency, row.environment_id);
  }
  async jobs(agency, limit = 100, { includeCurrent = false } = {}) {
    const current = "j.generation=e.generation AND e.enabled=1 AND r.active=1";
    const recent = includeCurrent
      ? `AND ((${current}) OR j.id IN (SELECT id FROM jobs WHERE agency_id=$1 ORDER BY created_at DESC LIMIT $2))`
      : "";
    return (
      await this.database.query(
        `SELECT j.*,p.phase AS current_phase,p.detail AS current_detail,p.started_at AS phase_started_at,e.project,e.name AS environment_name,r.release,r.frontend_urls,
         CASE WHEN ${current} THEN 1 ELSE 0 END AS is_current
         FROM jobs j LEFT JOIN job_progress p ON p.job_id=j.id JOIN environments e ON e.id=j.environment_id JOIN releases r ON r.id=j.release_id
         WHERE j.agency_id=$1 ${recent} ORDER BY j.created_at DESC ${includeCurrent ? "" : "LIMIT $2"}`,
        [agency, limit],
      )
    ).map(parseJob);
  }
  async job(agency, id) {
    const row = (
      await this.database.query(
        "SELECT * FROM jobs WHERE agency_id=$1 AND id=$2",
        [agency, id],
      )
    )[0];
    if (!row) throw new Error("Publication job not found.");
    return parseJob(row);
  }
  async releaseJobs(agency, releaseId) {
    return (
      await this.database.query(
        "SELECT * FROM jobs WHERE agency_id=$1 AND release_id=$2 ORDER BY generation DESC,created_at DESC LIMIT 10",
        [agency, releaseId],
      )
    ).map(parseJob);
  }
  async events(agency, id) {
    return this.database.query(
      "SELECT phase,detail,created_at FROM events WHERE agency_id=$1 AND job_id=$2 ORDER BY created_at,id",
      [agency, id],
    );
  }
}
export class SupersededError extends Error {
  constructor() {
    super("A newer content update or release replaced this job.");
  }
}
/** Expired ownership must not enqueue a new generation and cancel a healthy replacement. */
export class LeaseLostError extends SupersededError {}
