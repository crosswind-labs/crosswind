import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const bin = fileURLToPath(new URL("../bin/crosswind.mjs", import.meta.url));
const scope = { org: "demo", site: "example", environment: "staging" };
const target = "demo/example/staging";
const candidate = "https://review.example.com/checkout";
const prefix = "/v1/orgs/demo/sites/example/environments/";

async function fixture(t) {
  const cwd = await mkdtemp(join(tmpdir(), "crosswind-setup-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const calls = [];
  const setup = {
    scope,
    generation: 0,
    at: 1000,
    content: { accepted: false, sequence: 0 },
    releases: { active: [], registered: 0 },
    checks: {},
    contentUrl: "https://cms.example.com/posts",
    hasContentSecret: true,
    websiteUrl: "https://site.example.com/",
    notificationUrl: "https://site.example.com/api/crosswind",
    hasNotificationSecret: true,
  };
  let changed = false;
  const server = createServer(async (req, res) => {
    const { pathname, searchParams } = new URL(req.url, "http://localhost");
    const parts = [];
    for await (const chunk of req) parts.push(chunk);
    const body = parts.length ? JSON.parse(Buffer.concat(parts).toString()) : undefined;
    const path = pathname.slice(prefix.length);
    calls.push({ path, method: req.method, body, query: Object.fromEntries(searchParams) });
    function send(value, status = 200) {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(value));
    }
    if (!pathname.startsWith(prefix) || req.headers.authorization !== "Bearer secret-test-token")
      return send({ code: "UNAUTHORIZED" }, 401);
    if (path === "production" || path === "production/connections")
      return send({ connected: true });
    if (path === "staging/setup")
      return send({ ...setup, release: searchParams.get("release") ?? undefined });
    if (req.method === "POST" && path.startsWith("staging/checks/")) {
      const name = path.split("/").at(-1);
      const ok = name !== "candidate";
      const code = ok ? "CHECK_PASSED" : "WEBSITE_UNAVAILABLE_OR_PROTECTED";
      setup.checks[name] = {
        status: ok ? "passed" : "failed",
        code,
        at: 1001,
        generation: setup.generation,
        release: body.release,
        ...(name === "content"
          ? { sourceSequence: 5, documentCount: 13, target: setup.contentUrl }
          : {}),
        ...(name === "candidate" ? { target: body.url } : {}),
      };
      send({ ...setup, ok, code });
      if (changed) setup.checks[name].status = "stale";
      return;
    }
    send({ code: "UNKNOWN_ROUTE" }, 404);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const api = `http://127.0.0.1:${server.address().port}`;
  const env = {
    PATH: process.env.PATH,
    HOME: cwd,
    CROSSWIND_CONFIG_DIR: cwd,
    CROSSWIND_API_URL: api,
    CROSSWIND_TOKEN: "secret-test-token",
  };
  async function command(args, exit = 0, scoped = true) {
    const {
      stdout,
      stderr,
      code = 0,
    } = await promisify(execFile)(
      process.execPath,
      [bin, ...args, ...(scoped ? ["--scope", target] : []), "--non-interactive", "--json"],
      { cwd, env, timeout: 6000 },
    ).catch((error) => error);
    assert.equal(code, exit, stdout + stderr);
    assert.equal(stderr, "");
    assert.doesNotMatch(stdout, /secret-test-token|private-value/);
    assert.equal(stdout.trim().split("\n").length, 1);
    return JSON.parse(stdout);
  }
  return {
    cwd,
    setup,
    calls,
    command,
    invalidate: () => {
      changed = true;
    },
  };
}

test("unattended commands require an explicit target and never fall back to browser login or prompts", async (t) => {
  const { calls, command, cwd } = await fixture(t);
  for (const [args, code] of [
    [["connect"], "EXPLICIT_CHOICE_REQUIRED"],
    [["login"], "INTERACTIVE_LOGIN_REQUIRED"],
    [["cms", "sync"], "INVALID_ARGUMENTS"],
    [["verify"], "RELEASE_REQUIRED"],
    [["verify", "--release", "build"], "CANDIDATE_URL_REQUIRED"],
    [
      ["verify", "--release", "build", "--url", candidate + "?token=private-value"],
      "INVALID_CANDIDATE_URL",
    ],
    [["status", "--private-value"], "INVALID_ARGUMENTS"],
    [["doctor", "--check", "candidate", "--url", candidate], "RELEASE_REQUIRED"],
  ])
    assert.equal((await command(args, 1, false)).error.code, code);
  assert.equal(calls.length, 0);
  const linked = await command(
    ["connect", "--directory", ".", "--scope", "demo/example/production"],
    0,
    false,
  );
  assert.equal(linked.scope.environment, "production");
  const binding = await readFile(join(cwd, "crosswind.cloud.json"), "utf8");
  assert.doesNotMatch(binding, /secret-test-token/);
  for (const args of [["doctor"], ["retirement-policy", "set", "--keep", "1"], ["notify", "job"]])
    assert.equal((await command(args, 1, false)).error.code, "PRODUCTION_SCOPE_REQUIRED");
  assert.equal(calls.length, 2);
});

test("CMS diagnostics separate the probed inventory from accepted intake and work before activation", async (t) => {
  const { setup, calls, command } = await fixture(t);
  const early = await command(["doctor"]);
  assert.equal(early.ok, true);
  assert.deepEqual(
    early.results.map((r) => r.check),
    ["content", "receiver"],
  );
  assert.equal(early.status.content.accepted, false);
  const cms = await command(["cms", "status"]);
  assert.equal(cms.state, "waiting_for_snapshot");
  assert.match(cms.next, /first published inventory/);
  assert.equal(cms.check.sourceSequence, 5);
  assert.equal(cms.check.documentCount, 13);
  assert.equal(calls.at(-1).method, "GET");
  setup.content = {
    accepted: true,
    sequence: 4,
    revision: "save-4",
    acceptedAt: 1123,
    siteId: 123,
    documentCount: 12,
  };
  assert.equal((await command(["cms", "status"])).state, "source_ahead");
  setup.content.sequence = 6;
  assert.equal((await command(["cms", "status"])).state, "source_behind");
  setup.checks.content.status = "stale";
  const accepted = await command(["cms", "status"]);
  assert.equal(accepted.state, "accepted");
  assert.equal(accepted.content.siteId, 123);
  assert.equal(accepted.content.acceptedAt, 1123);
  assert.equal(accepted.check.status, "stale");
});

test("a missing first snapshot and a protected deployment produce one actionable failure each", async (t) => {
  const { setup, calls, command } = await fixture(t);
  setup.releases.active = ["build"];
  const args = ["--release", "build", "--url", candidate];
  const waiting = await command(["verify", ...args, "--wait"], 1);
  assert.equal(waiting.error.code, "PUBLICATION_REQUIRES_SNAPSHOT");
  assert.match(waiting.resume, /verify --scope demo\/example\/staging/);
  assert.deepEqual(calls[0].query, { release: "build", url: candidate });
  assert.equal(calls.length, 1);
  const failure = await command(["doctor", "--check", "candidate", ...args], 1);
  assert.equal(failure.ok, false);
  assert.equal(failure.error.code, "WEBSITE_UNAVAILABLE_OR_PROTECTED");
  assert.deepEqual(calls.at(-2).body, { release: "build", url: candidate });
  assert.equal(failure.status.checks.candidate.target, candidate);
});

test("a concurrent change invalidates a successful diagnostic before the CLI prints it", async (t) => {
  const { invalidate, command } = await fixture(t);
  invalidate();
  const report = await command(["doctor", "--check", "content"], 1);
  assert.equal(report.error.code, "SETUP_CHANGED_DURING_CHECK");
  assert.equal(report.results[0].status, "stale");
});

test("help lists setup and recovery before access administration", async () => {
  const { stdout } = await promisify(execFile)(process.execPath, [bin, "help", "cloud"]);
  assert.match(
    stdout,
    /cms status[\s\S]*verify --release[\s\S]*notify <job-id>[\s\S]*token create/,
  );
});
