import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync, execFile } from "node:child_process";
import {
  mkdtemp,
  readFile,
  writeFile,
  stat,
  chmod,
  rm,
} from "node:fs/promises";
import { promisify } from "node:util";
import { tmpdir } from "node:os";
import path from "node:path";
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { login, readPrivateJson } from "../lib/session.mjs";
const cli = new URL("../bin/crosswind.mjs", import.meta.url).pathname;
const execute = promisify(execFile);
test("token monitor enrolls all pages without exposing the administrator token", async () => {
  const calls = [];
  const api = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    calls.push(JSON.parse(Buffer.concat(chunks)));
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(calls.length === 1 ? { enrolled: 3, nextCursor: "a".repeat(32) } : { enrolled: 2 }));
  });
  await new Promise((resolve) => api.listen(0, "127.0.0.1", resolve));
  const directory = await mkdtemp(path.join(tmpdir(), "crosswind-monitor-"));
  try {
    const origin = `http://127.0.0.1:${api.address().port}`;
    const result = await execute(process.execPath, [cli, "token", "monitor", "--api", origin, "--scope", "org/site/staging", "--json"], { cwd: directory, env: { ...process.env, CROSSWIND_CONFIG_DIR: directory, CROSSWIND_TOKEN: "PRIVATE_ADMIN" } });
    assert.deepEqual(JSON.parse(result.stdout), { enrolled: 5 });
    assert.deepEqual(calls, [{}, { before: "a".repeat(32) }]);
    assert.doesNotMatch(result.stdout, /PRIVATE_ADMIN/);
  } finally {
    api.closeAllConnections();
    await new Promise((resolve) => api.close(resolve));
    await rm(directory, { recursive: true, force: true });
  }
});
test("identity CLI registers an explicit Vercel workload through the API", async () => {
  let received;
  const api = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    received = { url: req.url, method: req.method, body: JSON.parse(Buffer.concat(chunks)) };
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ identityId: "a".repeat(64) }));
  });
  await new Promise((resolve) => api.listen(0, "127.0.0.1", resolve));
  const directory = await mkdtemp(path.join(tmpdir(), "crosswind-identity-"));
  try {
    const origin = `http://127.0.0.1:${api.address().port}`;
    const args = [cli, "identity", "vercel", "--api", origin, "--scope", "org/site/staging", "--team", "team-slug", "--project", "web", "--team-id", "team_12345678", "--project-id", "prj_12345678", "--vercel-environment", "production", "--json"];
    const result = await execute(process.execPath, args, { cwd: directory, env: { ...process.env, CROSSWIND_CONFIG_DIR: directory, CROSSWIND_TOKEN: "admin-token" } });
    assert.equal(JSON.parse(result.stdout).identityId, "a".repeat(64));
    assert.deepEqual(received, { url: "/v1/orgs/org/sites/site/environments/staging/identities/vercel", method: "POST", body: { team: "team-slug", project: "web", teamId: "team_12345678", projectId: "prj_12345678", environment: "production" } });
  } finally {
    api.closeAllConnections();
    await new Promise((resolve) => api.close(resolve));
    await rm(directory, { recursive: true, force: true });
  }
});
test("credential check paginates and reports expiring active tokens without exposing secrets", async () => {
  const tokenId = "a".repeat(32), revokedId = "b".repeat(32), perpetualId = "c".repeat(32), now = Date.now();
  const paths = [];
  const api = createServer((req, res) => {
    paths.push(req.url);
    res.setHeader("content-type", "application/json");
    if (req.url.endsWith("?before=cursor1"))
      res.end(JSON.stringify({ items: [{ tokenId: revokedId, expires: now - 1, revoked: true }], nextCursor: "cursor2" }));
    else if (req.url.endsWith("?before=cursor2")) res.end(JSON.stringify({ items: [] }));
    else res.end(JSON.stringify({ items: [{ tokenId, label: "CMS", permissions: ["content"], expires: now + 86400_000 }, { tokenId: perpetualId, label: "Durable CMS", permissions: ["content"], expires: null }], nextCursor: "cursor1" }));
  });
  await new Promise((resolve) => api.listen(0, "127.0.0.1", resolve));
  const directory = await mkdtemp(path.join(tmpdir(), "crosswind-expiry-"));
  const origin = `http://127.0.0.1:${api.address().port}`;
  try {
    const args = [cli, "token", "check", "--api", origin, "--scope", "org/site/staging", "--days", "30", "--json"];
    let failure;
    try { await execute(process.execPath, args, { cwd: directory, env: { ...process.env, CROSSWIND_CONFIG_DIR: directory, CROSSWIND_TOKEN: "admin-token-secret" } }); }
    catch (error) { failure = error; }
    assert.equal(failure?.code, 1);
    const result = JSON.parse(failure.stdout);
    assert.equal(result.ok, false);
    assert.deepEqual(result.expiring.map((item) => item.tokenId), [tokenId]);
    assert.ok(!failure.stdout.includes("admin-token-secret"));
    assert.equal(paths.length, 3);
  } finally {
    api.closeAllConnections();
    await new Promise((resolve) => api.close(resolve));
    await rm(directory, { recursive: true, force: true });
  }
});
test("CLI creates a non-expiring scoped credential in a private file", async () => {
  const tokenId = "a".repeat(32), token = `cw_${tokenId}.${"b".repeat(43)}`;
  let body;
  const api = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    body = JSON.parse(Buffer.concat(chunks));
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ token, tokenId, expiresAt: null }));
  });
  await new Promise((resolve) => api.listen(0, "127.0.0.1", resolve));
  const directory = await mkdtemp(path.join(tmpdir(), "crosswind-never-expire-"));
  try {
    const origin = `http://127.0.0.1:${api.address().port}`;
    const args = [cli, "token", "create", "--api", origin, "--scope", "org/site/staging", "--permission", "content", "--label", "CMS", "--output", "token", "--never-expires", "--json"];
    const result = await execute(process.execPath, args, { cwd: directory, env: { ...process.env, CROSSWIND_CONFIG_DIR: directory, CROSSWIND_TOKEN: "owner" } });
    assert.equal(JSON.parse(result.stdout).expiresAt, null);
    assert.deepEqual(body, { permissions: ["content"], label: "CMS", neverExpires: true });
    assert.equal(await readFile(path.join(directory, "token"), "utf8"), token + "\n");
    assert.equal((await stat(path.join(directory, "token"))).mode & 0o077, 0);
    assert.doesNotMatch(result.stdout, /cw_/);
  } finally {
    api.closeAllConnections();
    await new Promise((resolve) => api.close(resolve));
    await rm(directory, { recursive: true, force: true });
  }
});
test("project creation sends the caller's stable request ID for safe retries", async () => {
  const calls = [];
  const api = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    calls.push({ url: req.url, key: req.headers["idempotency-key"], body: JSON.parse(Buffer.concat(chunks)) });
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ created: calls.length === 1 }));
  });
  await new Promise((resolve) => api.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${api.address().port}`;
  const directory = await mkdtemp(path.join(tmpdir(), "crosswind-create-"));
  try {
    const args = [cli, "project", "create", "--api", origin, "--org", "agency", "--site", "example", "--name", "Example", "--environment", "staging", "--request-id", "example-create-request-001", "--json"];
    const options = { cwd: directory, env: { ...process.env, CROSSWIND_CONFIG_DIR: directory, CROSSWIND_TOKEN: "account-session" } };
    assert.equal(JSON.parse((await execute(process.execPath, args, options)).stdout).created, true);
    assert.equal(JSON.parse((await execute(process.execPath, args, options)).stdout).created, false);
    assert.deepEqual(calls[0], calls[1]);
    assert.equal(calls[0].key, "example-create-request-001");
    assert.equal(calls[0].url, "/v1/orgs/agency/projects");
  } finally {
    api.closeAllConnections();
    await new Promise((resolve) => api.close(resolve));
    await rm(directory, { recursive: true, force: true });
  }
});
test("global CLI capabilities and skill installation work outside any repository without a local dependency", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "crosswind-global-"));
  try {
    const capabilities = spawnSync(
      process.execPath,
      [cli, "capabilities", "--json"],
      { cwd: directory, encoding: "utf8" },
    );
    assert.equal(capabilities.status, 0);
    assert.equal(JSON.parse(capabilities.stdout).configuresApplication, false);
    const result = spawnSync(
      process.execPath,
      [cli, "skill", "--directory", directory, "--json"],
      { cwd: tmpdir(), encoding: "utf8" },
    );
    assert.equal(result.status, 0);
    assert.ok(
      (
        await readFile(
          path.join(directory, ".agents/skills/crosswind/SKILL.md"),
          "utf8",
        )
      ).includes("receiveManagedNotification"),
    );
    assert.equal(
      spawnSync(
        process.execPath,
        [cli, "skill", "--directory", directory, "--json"],
        { encoding: "utf8" },
      ).status,
      1,
    );
  } finally {
    await rm(directory, { recursive: true });
  }
});
test("browser sign-in checks callback state, exchanges PKCE and saves only a private user credential", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "crosswind-auth-")),
    previous = process.env.CROSSWIND_CONFIG_DIR;
  process.env.CROSSWIND_CONFIG_DIR = directory;
  let challenge, expectedRedirect, callbackDone;
  const callbackCompleted = new Promise((resolve) => {
    callbackDone = resolve;
  });
  const api = createServer(async (req, res) => {
    res.setHeader("content-type", "application/json");
    if (req.url === "/auth/cli/config") {
      res.end(JSON.stringify({ protocol: 1, apiUrl: origin }));
      return;
    }
    if (req.url === "/v1/cli/exchange") {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const body = JSON.parse(Buffer.concat(chunks));
      assert.equal(
        createHash("sha256").update(body.verifier).digest("base64url"),
        challenge,
      );
      assert.equal(body.redirectUri, expectedRedirect);
      res.end(
        JSON.stringify({
          token:
            "cwu_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
          tokenId: "a".repeat(32),
          expiresAt: Date.now() + 90000,
        }),
      );
      return;
    }
    res.writeHead(404);
    res.end("{}");
  });
  await new Promise((resolve) => api.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${api.address().port}`;
  try {
    const result = await login({
      dashboardUrl: origin,
      noBrowser: true,
      timeoutMs: 10000,
      output: (value) => {
        const target = new URL(value.match(/http:\/\/[^\s]+/)[0]);
        challenge = target.searchParams.get("code_challenge");
        expectedRedirect = target.searchParams.get("redirect_uri");
        void (async () => {
          assert.equal(
            (
              await fetch(
                expectedRedirect + "?state=bad&code=" + "a".repeat(43),
              )
            ).status,
            400,
          );
          await fetch(
            expectedRedirect +
              "?" +
              new URLSearchParams({
                state: target.searchParams.get("state"),
                code: "a".repeat(43),
              }),
          );
          callbackDone();
        })();
      },
    });
    await callbackCompleted;
    assert.equal(result.signedIn, true);
    assert.ok(
      !JSON.stringify(result).includes(
        "cwu_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      ),
    );
    const file = path.join(directory, "auth.json");
    const store = JSON.parse(await readFile(file, "utf8"));
    assert.equal(
      store.sessions[origin].token,
      "cwu_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    );
    assert.equal((await stat(file)).mode & 0o077, 0);
    await chmod(file, 0o644);
    await assert.rejects(
      readPrivateJson(file),
      /CREDENTIAL_FILE_MUST_BE_PRIVATE/,
    );
  } finally {
    if (previous === undefined) delete process.env.CROSSWIND_CONFIG_DIR;
    else process.env.CROSSWIND_CONFIG_DIR = previous;
    api.closeAllConnections();
    await new Promise((resolve) => api.close(resolve));
    await rm(directory, { recursive: true });
  }
});

test("logout revokes the saved session even with an ambient machine token; expired logout and failed token creation clean up local files", async () => {
  const directory = await mkdtemp(
    path.join(tmpdir(), "crosswind-session-cleanup-"),
  );
  const tokenId = "a".repeat(32),
    token = `cwu_${tokenId}.${"b".repeat(43)}`;
  const calls = [];
  const api = createServer((req, res) => {
    calls.push({ url: req.url, authorization: req.headers.authorization });
    req.resume();
    res.setHeader("content-type", "application/json");
    if (req.url === `/v1/cli/sessions/${tokenId}`) res.end('{"revoked":true}');
    else {
      res.writeHead(403);
      res.end('{"error":{"code":"FORBIDDEN"}}');
    }
  });
  await new Promise((resolve) => api.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${api.address().port}`;
  const env = {
    ...process.env,
    CROSSWIND_CONFIG_DIR: directory,
    CROSSWIND_TOKEN: "machine-credential",
  };
  const run = (args) =>
    execute(process.execPath, [cli, ...args, "--api", origin, "--json"], {
      cwd: directory,
      env,
    });
  const save = (expiresAt) =>
    writeFile(
      path.join(directory, "auth.json"),
      JSON.stringify({
        version: 1,
        lastApi: origin,
        sessions: { [origin]: { tokenId, token, expiresAt } },
      }),
      { mode: 0o600 },
    );
  try {
    await save(Date.now() + 60000);
    assert.equal(JSON.parse((await run(["logout"])).stdout).signedOut, true);
    assert.equal(calls[0].authorization, `Bearer ${token}`);
    await save(1);
    assert.equal(JSON.parse((await run(["logout"])).stdout).expired, true);
    assert.equal(calls.length, 1);
    await assert.rejects(
      run([
        "token",
        "create",
        "--scope",
        "org/site/staging",
        "--permission",
        "read",
        "--label",
        "test",
        "--output",
        "read-token",
      ]),
    );
    await assert.rejects(stat(path.join(directory, "read-token")), {
      code: "ENOENT",
    });
  } finally {
    api.closeAllConnections();
    await new Promise((resolve) => api.close(resolve));
    await rm(directory, { recursive: true });
  }
});

test("explicit linking verifies the scope without account discovery and leaves no binding after permission denial", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "crosswind-scope-link-"));
  let deny = true;
  const calls = [];
  const api = createServer((req, res) => {
    calls.push(req.url);
    req.resume();
    res.setHeader("content-type", "application/json");
    if (req.url.endsWith("/connections") && deny) {
      res.writeHead(403);
      res.end('{"error":{"code":"FORBIDDEN"}}');
    } else res.end("{}");
  });
  await new Promise((resolve) => api.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${api.address().port}`;
  const args = [
    cli,
    "connect",
    "--directory",
    directory,
    "--api",
    origin,
    "--scope",
    "org/site/staging",
    "--json",
  ];
  const env = {
    ...process.env,
    CROSSWIND_CONFIG_DIR: directory,
    CROSSWIND_TOKEN: "scoped-admin-credential",
  };
  try {
    await assert.rejects(execute(process.execPath, args, { env }));
    await assert.rejects(stat(path.join(directory, "crosswind.cloud.json")), {
      code: "ENOENT",
    });
    deny = false;
    const result = await execute(process.execPath, args, { env });
    assert.equal(JSON.parse(result.stdout).connected, true);
    assert.ok(
      calls.every((url) =>
        url.startsWith("/v1/orgs/org/sites/site/environments/staging"),
      ),
    );
    assert.equal(
      JSON.parse(
        await readFile(path.join(directory, "crosswind.cloud.json"), "utf8"),
      ).scope.environment,
      "staging",
    );
  } finally {
    api.closeAllConnections();
    await new Promise((resolve) => api.close(resolve));
    await rm(directory, { recursive: true });
  }
});

test("CLI exposes existing job diagnostics, notification retry and safe release controls", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "crosswind-operations-"));
  const calls = [];
  const api = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    calls.push({
      url: req.url,
      method: req.method,
      body: Buffer.concat(chunks).toString("utf8"),
    });
    res.setHeader("content-type", "application/json");
    res.end("{}");
  });
  await new Promise((resolve) => api.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${api.address().port}`;
  const env = {
    ...process.env,
    CROSSWIND_CONFIG_DIR: directory,
    CROSSWIND_TOKEN: "scoped-credential",
  };
  try {
    for (const args of [
      ["usage"],
      ["jobs", "--before", "cursor-1"],
      ["job", "job-1"],
      ["attempts", "job-1"],
      ["notify", "job-1"],
      ["retire", "release-1"],
      ["rollback", "release-1"],
    ]) {
      await execute(
        process.execPath,
        [
          cli,
          ...args,
          "--api",
          origin,
          "--scope",
          "org/site/staging",
          "--json",
        ],
        { cwd: directory, env },
      );
    }
    assert.deepEqual(
      calls.map((c) => [c.method, c.url.split("/environments/staging")[1]]),
      [
        ["GET", "/usage"],
        ["GET", "/jobs?before=cursor-1"],
        ["GET", "/jobs/job-1"],
        ["GET", "/jobs/job-1/attempts"],
        ["POST", "/jobs/job-1/notify"],
        ["POST", "/releases/release-1/retire"],
        ["GET", "/retirement-policy"],
        ["POST", "/releases/release-1/activate"],
      ],
    );
    assert.deepEqual(JSON.parse(calls.at(-1).body), { exclusive: true });
    await assert.rejects(
      execute(
        process.execPath,
        [
          cli,
          "job",
          "../other",
          "--api",
          origin,
          "--scope",
          "org/site/staging",
          "--json",
        ],
        { cwd: directory, env },
      ),
    );
    assert.equal(calls.length, 8);
  } finally {
    api.closeAllConnections();
    await new Promise((resolve) => api.close(resolve));
    await rm(directory, { recursive: true });
  }
});

test("rollback with a retirement policy prepares additively and does not retire the live release", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "crosswind-rollback-"));
  const calls = [];
  const api = createServer(async (req, res) => {
    const chunks = []; for await (const chunk of req) chunks.push(chunk);
    calls.push({ url: req.url, method: req.method, body: Buffer.concat(chunks).toString("utf8") });
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(req.url.endsWith("/retirement-policy") ? { keep: 1, primary: "live", retained: [] } : { jobs: ["job-1"] }));
  });
  await new Promise((resolve) => api.listen(0, "127.0.0.1", resolve));
  try {
    const result = await execute(process.execPath, [cli, "rollback", "old", "--api", `http://127.0.0.1:${api.address().port}`, "--scope", "org/site/staging", "--json"], { cwd: directory, env: { ...process.env, CROSSWIND_CONFIG_DIR: directory, CROSSWIND_TOKEN: "scoped-credential" } });
    assert.equal(JSON.parse(result.stdout).prepared, true);
    assert.deepEqual(JSON.parse(calls.at(-1).body), {});
  } finally { api.closeAllConnections(); await new Promise((resolve) => api.close(resolve)); await rm(directory, { recursive: true }); }
});
