import { withReleaseDirectory } from "./compiler.mjs";
import http from "node:http";
import path from "node:path";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { Worker } from "node:worker_threads";
import { SqliteDatabase } from "./database.mjs";
import { PlatformRepository, compilerSlots } from "./repository.mjs";
import { LocalArtifactStore } from "./artifacts.mjs";
import { compileDeadline, HttpManifestStore, Platform, QueueBusyError } from "./platform.mjs";
import { SecretVault, equalSecret, identifier } from "./security.mjs";
import { deliveryFor } from "./delivery.mjs";

export const hostProtocol = 1;

/** Trusted release code in a worker thread, so Tailwind never blocks notifications. */
export class ThreadCompiler {
  async compile(artifact, snapshot, { signal } = {}) {
    signal?.throwIfAborted();
    return withReleaseDirectory(artifact, (directory) =>
      this.#run(artifact, snapshot, directory, signal),
    );
  }
  #run(artifact, snapshot, directory, signal) {
    signal?.throwIfAborted();
    return new Promise((resolve, reject) => {
      const thread = new Worker(new URL("./compiler-thread.mjs", import.meta.url), {
        workerData: { artifact, snapshot, directory },
      });
      let settled = false;
      const settle = (callback, value) => {
        if (settled) return;
        settled = true;
        signal?.removeEventListener("abort", abort);
        void thread.terminate().then(() => callback(value), reject);
      };
      const abort = () => settle(reject, signal.reason);
      signal?.addEventListener("abort", abort, { once: true });
      thread.once("message", (message) =>
        Object.hasOwn(message, "error")
          ? settle(reject, new Error(message.error))
          : settle(resolve, message.result),
      );
      thread.once("error", (error) => settle(reject, error));
      thread.once("exit", (code) =>
        settle(reject, new Error(`Compiler exited without a result (${code}).`)),
      );
    });
  }
}

export class HostError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

const digestToken = (token) => createHash("sha256").update(token).digest("hex");

async function atomicJson(file, value) {
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, JSON.stringify(value, null, 2) + "\n", { mode: 0o600 });
    await rename(temporary, file);
  } finally {
    await rm(temporary, { force: true });
  }
}

/**
 * Self-hosted runtime for the platform's publication engine: one process serves
 * every site and environment on a server. CMS adapters, CI, and operator tools
 * use the same routes, so either backend can replace the other.
 */
export class CssHost {
  #draining;
  #again = false;
  #rescan;
  #timer;
  #server;
  #stop = new AbortController();
  #closing;
  static async open({ data, local = false, compiler, compileTimeoutMs, disk, source, manifests, fetch: fetcher = fetch, log = console.log } = {}) {
    if (!data) throw new Error("Choose a host data directory.");
    await mkdir(data, { recursive: true, mode: 0o700 });
    const keyFile = path.join(data, "vault.key");
    let key = (await readFile(keyFile, "utf8").catch(() => "")).trim();
    if (!key) {
      key = randomBytes(32).toString("base64");
      await writeFile(keyFile, key + "\n", { mode: 0o600, flag: "wx" }).catch(async (error) => {
        if (error.code !== "EEXIST") throw error;
        key = (await readFile(keyFile, "utf8")).trim();
      });
    }
    const settings = await CssHost.settings(data);
    compileTimeoutMs = compileDeadline(compileTimeoutMs ?? settings.compileTimeoutMs);
    const database = await SqliteDatabase.open(path.join(data, "platform.sqlite"));
    const repository = new PlatformRepository(database, new SecretVault(key), {
      local: local || settings.local === true,
      slots: settings.slots ?? 1,
    });
    await repository.migrate();
    return new CssHost({ data, database, repository, compiler, compileTimeoutMs, disk, source, manifests, fetcher, log });
  }
  static async settings(data) {
    return JSON.parse(
      await readFile(path.join(data, "host.json"), "utf8").catch((error) => {
        if (error.code === "ENOENT") return "{}";
        throw error;
      }),
    );
  }
  constructor({ data, database, repository, compiler, compileTimeoutMs, disk, source, manifests, fetcher, log }) {
    Object.assign(this, { data, database, repository, fetcher, log });
    this.platform = new Platform({
      repository,
      artifacts: new LocalArtifactStore(path.join(data, "packages")),
      compiler: compiler ?? new ThreadCompiler(),
      compileTimeoutMs,
      queue: { dispatch: async () => this.wake() },
      source,
      manifests: manifests ?? ((environment) => new HttpManifestStore(environment, { fetch: fetcher })),
      disk,
      fetch: fetcher,
    });
  }
  async agency() {
    const { agency } = await CssHost.settings(this.data);
    if (!agency) throw new HostError("Apply a host configuration first.", 409);
    return agency;
  }

  /** Declarative setup. Secrets arrive on stdin and are sealed in the database. */
  async apply(value) {
    const settings = await CssHost.settings(this.data);
    const compileTimeoutMs = compileDeadline(value.compileTimeoutMs ?? this.platform.compileTimeoutMs);
    const slots = compilerSlots(value.slots === undefined ? this.repository.slots : value.slots);
    const agency = identifier(value.agency);
    if (settings.agency && settings.agency !== agency)
      throw new Error(`This host belongs to agency ${settings.agency}.`);
    await this.repository.addAgency({ id: agency, name: value.agencyName ?? agency });
    const environments = [];
    for (const environment of value.environments ?? [])
      environments.push(await this.repository.saveEnvironment(agency, environment));
    const connectors = (value.connectors ?? settings.connectors ?? []).map((connector) => ({
      id: identifier(connector.id),
      environments: connector.environments ?? ["*"],
      hash: connector.token ? digestToken(connector.token) : connector.hash,
    }));
    if (connectors.some((connector) => !/^[a-f0-9]{64}$/.test(connector.hash ?? "")))
      throw new Error("Each connector needs a token.");
    await atomicJson(path.join(this.data, "host.json"), {
      ...settings,
      agency,
      compileTimeoutMs,
      slots,
      port: value.port ?? settings.port ?? 4919,
      bind: value.bind ?? settings.bind ?? "127.0.0.1",
      connectors,
    });
    this.repository.slots = slots;
    this.platform.compileTimeoutMs = compileTimeoutMs;
    return {
      agency,
      environments: environments.map(({ id, project, name, site_id, frontend_url }) => ({
        id,
        project,
        name,
        siteId: site_id,
        frontendUrl: frontend_url,
      })),
      connectors: connectors.map(({ id, environments }) => ({ id, environments })),
    };
  }

  async status({ verify = true } = {}) {
    const agency = await this.agency();
    const environments = await this.repository.environments(agency);
    const releases = (await this.repository.releases(agency)).filter((r) => r.active);
    const rows = await this.repository.jobs(agency, 20, { includeCurrent: true });
    const jobs = rows.map((job) => ({
      id: job.id,
      environment: job.environment_id,
      release: job.release,
      status: job.status,
      current: Boolean(job.is_current),
      published: Boolean(job.manifest),
      delivery: deliveryFor(job, job.frontend_urls),
      phase: job.current_phase,
      error: job.error,
      updatedAt: Number(job.updated_at),
    }));
    // The trusted status command can read manifests. The public process
    // health endpoint must never fan out to external CMSs on every poll.
    const enabled = new Set(environments.filter((env) => env.enabled).map((env) => env.id));
    const checks = verify ? await this.platform.publicationStates(
      agency, releases.filter((release) => enabled.has(release.environment_id)), rows,
    ) : [];
    return {
      publications: checks,
      ok: !checks.some(({ state }) => state !== "ready") && !jobs.some((job) => job.current && (
        job.status === "failed" ||
        (job.published && !["acknowledged", "not_configured"].includes(job.delivery.status))
      )),
      protocol: hostProtocol,
      agency,
      environments: environments.map((environment) => ({
        id: environment.id,
        project: environment.project,
        name: environment.name,
        enabled: Boolean(environment.enabled),
        releases: releases
          .filter((release) => release.environment_id === environment.id)
          .map((release) => release.release),
      })),
      jobs,
    };
  }

  /** Connector routes shared by HTTP clients (scoped tokens) and SSH operators. */
  async connector(route, value, { trusted = false, scopes = [] } = {}) {
    const agency = await this.agency();
    const parts = route.split("/").filter(Boolean).map(decodeURIComponent);
    const environment = async (id) => {
      const row = await this.repository.environment(agency, id).catch(() => {
        throw new HostError("Environment not found.", 404);
      });
      if (!trusted && !["*", row.id, row.name].some((scope) => scopes.includes(scope)))
        throw new HostError("This credential cannot use that environment.", 403);
      return row;
    };
    if (route === "status" && value === undefined)
      return trusted ? this.status() : { protocol: hostProtocol, host: true };
    if (parts[0] === "releases" && parts.length === 3 && value === undefined) {
      const env = await environment(parts[1]);
      const readiness = await this.platform.readiness(agency, env.id, parts[2]);
      if (!readiness) throw new HostError("Compiler release not found.", 404);
      return readiness;
    }
    if (value === undefined) throw new HostError("Endpoint not found.", 404);
    const env = await environment(value.environment);
    if (route === "releases") {
      const { release, jobs } = await this.platform.release(agency, env.id, value.artifact, {
        frontendUrls: value.frontendUrls,
        publish: value.publish !== false,
        trusted,
      });
      return {
        release: {
          id: release.id,
          release: release.release,
          artifactHash: release.artifact_hash,
          created: release.created,
          reactivated: release.reactivated,
        },
        jobs,
      };
    }
    if (route === "publish") return { jobs: await this.platform.enqueue(agency, env.id) };
    if (route === "retry" && trusted) {
      const job = await this.repository.job(agency, value.job);
      if (job.environment_id !== env.id || !job.manifest)
        throw new HostError("Choose a failed delivery for this environment.", 400);
      const jobs = await this.repository.retry(agency, job.id);
      this.wake();
      return { jobs };
    }
    if (route === "frontends" && trusted) {
      const name = value.release
        ?? (await this.repository.releases(agency)).find((row) => row.environment_id === env.id && row.active)?.release;
      if (!name) throw new HostError("Compiler release not found.", 404);
      const urls = value.urls ?? (value.url ? [value.url] : []);
      if (!urls.length) throw new HostError("A frontend webhook URL is required.", 400);
      return {
        ok: true,
        release: name,
        frontendUrls: await this.repository.setReleaseFrontends(
          agency,
          env.id,
          name,
          urls,
          { replace: value.replace === true },
        ),
      };
    }
    if ((route === "retire" || route === "activate") && trusted) {
      const release = (await this.repository.releases(agency)).find(
        (row) => row.environment_id === env.id && row.release === value.release,
      );
      if (!release) throw new HostError("Compiler release not found.", 404);
      await this.repository.setReleaseActive(agency, release.id, route === "activate");
      return { ok: true, release: release.release, active: route === "activate" };
    }
    throw new HostError("Endpoint not found.", 404);
  }

  /** Only the serving process runs jobs; short-lived CLI calls leave them queued. */
  wake() {
    if (this.#server && !this.#stop.signal.aborted) void this.drain();
  }
  #requestScan() {
    this.#again = true;
    this.#rescan?.();
  }
  drain() {
    if (this.#draining) this.#requestScan();
    else this.#draining = this.#runReady();
    return this.#draining;
  }
  async #runReady() {
    // A save can arrive while another environment is compiling. Fill spare
    // slots immediately, while the repository still fences every claim.
    const active = new Map();
    const deferred = new Set();
    try {
      do {
        this.#again = false;
        const slots = this.repository.slots;
        if (active.size < slots) {
          for (const { id, environment_id } of await this.repository.ready(slots + 10)) {
            if (this.#stop.signal.aborted || active.size >= slots) break;
            if (active.has(environment_id) || deferred.has(id)) continue;
            const task = this.#runJob(id)
              .catch((error) => {
                // Avoid a tight loop on another process's lease or a failed claim.
                deferred.add(id);
                if (!(error instanceof QueueBusyError))
                  this.log(JSON.stringify({ event: "retry", id, error: error.message }));
              })
              .finally(() => {
                active.delete(environment_id);
                this.#requestScan();
              });
            active.set(environment_id, task);
          }
        }
        if (active.size && !this.#again && !this.#stop.signal.aborted) {
          await new Promise((resolve) => { this.#rescan = resolve; });
          this.#rescan = undefined;
        }
      } while (this.#again && !this.#stop.signal.aborted);
    } finally {
      if (active.size) await Promise.allSettled(active.values());
      this.#draining = undefined;
    }
  }
  async #runJob(id) {
    const result = await this.platform.run(id, { signal: this.#stop.signal });
    this.log(
      JSON.stringify({
        event: "job",
        id,
        state: result.state,
        ...(result.manifest
          ? { release: result.manifest.release, hash: result.manifest.hash, bytes: result.manifest.bytes }
          : {}),
      }),
    );
  }

  async listen({ port, bind } = {}) {
    const settings = await CssHost.settings(this.data);
    this.#server = http.createServer((request, response) => this.#handle(request, response));
    this.#server.requestTimeout = 60_000;
    this.#server.headersTimeout = 10_000;
    await new Promise((resolve, reject) => {
      this.#server.once("error", reject);
      this.#server.listen(port ?? settings.port ?? 4919, bind ?? settings.bind ?? "127.0.0.1", resolve);
    });
    this.#timer = setInterval(() => this.wake(), 2000);
    this.wake();
    return this.#server.address();
  }
  close() {
    this.#closing ??= this.#close();
    return this.#closing;
  }
  async #close() {
    this.#stop.abort();
    clearInterval(this.#timer);
    if (this.#server) await new Promise((resolve) => {
      this.#server.close(resolve);
      this.#server.closeAllConnections();
    });
    await this.#draining;
    await this.database.close();
  }

  async #handle(request, response) {
    const reply = (status, value) => {
      response.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      response.end(JSON.stringify(value));
    };
    const read = async (limit, allowPreparedRelease = false) => {
      const maxArtifact = 32 * 1024 * 1024;
      const maxRequest = allowPreparedRelease ? maxArtifact + 100_000 : limit;
      const chunks = [];
      let size = 0;
      for await (const chunk of request) {
        size += chunk.length;
        if (size > maxRequest) throw new HostError("Request exceeds the size limit.", 413);
        chunks.push(chunk);
      }
      const value = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      if (size > limit) {
        // The larger allowance covers only the embedded Node compiler and its assets.
        if (value?.artifact?.format !== "crosswind-managed-release")
          throw new HostError("Request exceeds the size limit.", 413);
        const { artifact, ...envelope } = value;
        if (
          Buffer.byteLength(JSON.stringify(artifact)) > maxArtifact ||
          Buffer.byteLength(JSON.stringify(envelope)) > 100_000
        ) throw new HostError("Request exceeds the size limit.", 413);
      }
      return value;
    };
    try {
      const url = new URL(request.url, "http://host");
      const parts = url.pathname.split("/").filter(Boolean);
      if (request.method === "GET" && url.pathname === "/status") {
        if (!(await CssHost.settings(this.data)).agency)
          return reply(200, { ok: true, protocol: hostProtocol, configured: false });
        const status = await this.status({ verify: false });
        const current = status.jobs.filter((job) => job.current);
        const count = (state) => current.filter((job) => job.status === state).length;
        return reply(200, {
          ok: status.ok,
          readiness: "unchecked",
          protocol: hostProtocol,
          configured: true,
          environments: status.environments.length,
          queued: count("queued"),
          running: count("running"),
          failed: count("failed"),
          awaitingDelivery: current.filter((job) => job.published && job.delivery.outstanding.length).length,
        });
      }
      if (request.method === "POST" && parts[0] === "api" && parts[1] === "events" && parts.length === 4) {
        const event = await read(8192);
        try {
          const jobs = await this.platform.accept(
            parts[2],
            parts[3],
            request.headers["x-crosswind-token"],
            event,
          );
          return reply(202, { ok: true, jobs });
        } catch (error) {
          if (/not found|Unauthorized/.test(error.message)) return reply(403, { ok: false });
          throw error;
        }
      }
      if (parts[0] === "api" && parts[1] === "connector" && parts[2] === "v1") {
        const token = request.headers.authorization?.replace(/^Bearer /, "") ?? "";
        const { connectors = [] } = await CssHost.settings(this.data);
        const connector = connectors.find((value) => equalSecret(digestToken(token), value.hash));
        if (!token || !connector) return reply(401, { error: "Unauthorized." });
        const route = parts.slice(3).join("/");
        const value = request.method === "POST"
          ? await (route === "releases" ? read(3_500_000, true) : read(100_000))
          : undefined;
        const result = await this.connector(route, value, { scopes: connector.environments });
        return reply(route === "releases" && result.release?.created ? 201 : 200, result);
      }
      reply(404, { error: "Endpoint not found." });
    } catch (error) {
      if (error instanceof HostError) return reply(error.status, { error: error.message });
      if (error instanceof SyntaxError) return reply(400, { error: "Invalid JSON request." });
      const message = String(error.message ?? "");
      this.log(JSON.stringify({ event: "request-error", error: message }));
      reply(400, {
        error: /^(Invalid |Configure |A release|The compiler package|Register |Environment )/.test(message)
          ? message
          : "The request failed. Check the host logs.",
      });
    }
  }
}
