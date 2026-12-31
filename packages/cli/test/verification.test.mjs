import assert from "node:assert/strict";
import test from "node:test";
import { checkProgress, deliveryProgress } from "../lib/setup-progress.mjs";
import { verifyCommand } from "../lib/verification.mjs";

const scope = { org: "agency", site: "demo", environment: "staging" };
const release = "build-1";
const url = "https://preview.example/about";
const setupPath = "/setup?" + new URLSearchParams({ release, url });
const generation = 8;
const hash = "a".repeat(64);
const jobId = "job-8";
const publication = 5;
const proof = { release, generation, hash, jobId, publication, at: 900, status: "passed" };

function ready() {
  return {
    scope,
    at: 1000,
    generation,
    content: { accepted: true, sequence: 12, revision: "cms-12" },
    releases: { active: [release, "build-0"] },
    job: {
      id: jobId,
      release,
      generation,
      publication,
      hash,
      status: "published",
      phase: "published",
      updatedAt: 940,
    },
    checks: {
      publication: { ...proof },
      candidate: { ...proof, at: 950, target: url },
    },
    delivery: {
      release,
      jobId,
      generation,
      publication,
      required: 2,
      delivered: 2,
      receivers: ["default", "preview"].map((kind, index) => ({
        id: String(index).repeat(64),
        origin: "https://preview.example",
        kind,
        status: "delivered",
        attempts: 1,
        at: 920 + index,
      })),
    },
  };
}

async function run(steps, flags = {}) {
  const output = [],
    calls = [];
  const client = {
    scope,
    token: "PRIVATE",
    async scoped(path, { signal, method = "GET", body }) {
      calls.push({ path, method, body, signal });
      const step = steps[calls.length - 1];
      if (step instanceof Error) throw step;
      return typeof step === "function" ? step() : step;
    },
  };
  const before = process.exitCode;
  process.exitCode = undefined;
  try {
    const v = { release, url, json: true, ...flags };
    await verifyCommand({
      client,
      v,
      print: (value) => output.push(value),
      timeout: Number(v.timeout ?? 3),
    });
    assert.equal(output.length, 1);
    const [report] = output;
    if (v.json) assert.equal(process.exitCode, report.ok ? undefined : 1);
    assert(calls.every(({ signal }) => signal instanceof AbortSignal));
    return { report, calls, paths: calls.map(({ path }) => path), exitCode: process.exitCode };
  } finally {
    process.exitCode = before;
  }
}

test("a receiver 404 waits for delivery and a page 404 retries only the candidate", async () => {
  const waiting = ready(),
    missing = ready();
  const receiver = waiting.delivery.receivers[1];
  Object.assign(receiver, { status: "failed", code: "RECEIVER_NOT_FOUND" });
  waiting.delivery.delivered = 1;
  waiting.job.notification = "pending";
  delete waiting.checks.candidate;
  delete missing.checks.candidate;
  const { report, paths } = await run(
    [
      waiting,
      missing,
      { ...missing, ok: false, code: "PAGE_NOT_FOUND" },
      missing,
      { ...ready(), ok: true },
      ready(),
    ],
    { wait: true, timeout: 8 },
  );
  assert.equal(report.ok, true);
  assert.deepEqual(paths, [
    setupPath,
    setupPath,
    "/checks/candidate",
    setupPath,
    "/checks/candidate",
    setupPath,
  ]);
  waiting.job.notification = "failed";
  assert.equal((await run([waiting], { wait: true })).report.error.code, "DELIVERY_FAILED");
});

test("a complete gate reads authoritative status twice and performs no mutation", async () => {
  const { report, paths } = await run([ready(), ready()]);
  assert.deepEqual(paths, [setupPath, setupPath]);
  assert.equal(report.ok, true);
  assert.deepEqual(report.scope, scope);
  assert.equal(report.release, release);
  assert.equal(report.url, url);
  assert.equal(report.generation, generation);
  assert.equal(report.jobId, jobId);
  assert.deepEqual(report.checks, ready().checks);
  assert.deepEqual(report.delivery, ready().delivery);
  assert.equal(report.at, 1000);
  assert(!report.resume);
});

test("only missing proofs run, in publication then delivery then candidate order", async () => {
  const initial = ready(),
    published = ready();
  initial.checks = {};
  delete published.checks.candidate;
  const { report, paths, calls } = await run([
    initial,
    { ok: true, ...published },
    { ok: true, ...ready() },
    ready(),
  ]);
  assert.equal(report.ok, true);
  assert.deepEqual(paths, [setupPath, "/checks/publication", "/checks/candidate", setupPath]);
  assert.deepEqual(
    calls.map((c) => c.method),
    ["GET", "POST", "POST", "GET"],
  );
  assert.deepEqual(calls[1].body, { release });
  assert.deepEqual(calls[2].body, { release, url });
});

test("missing first inventory, retired builds and failed or superseded jobs exit immediately", async () => {
  for (const [change, code] of [
    [{ content: { accepted: false }, generation: 0, job: null }, "PUBLICATION_REQUIRES_SNAPSHOT"],
    [{ releases: { active: [] } }, "RELEASE_NOT_ACTIVE"],
    [{ job: { ...ready().job, status: "failed", error: "PRIVATE" } }, "JOB_FAILED"],
    [{ job: { ...ready().job, status: "superseded" } }, "JOB_SUPERSEDED"],
    [{ job: { ...ready().job, generation: generation - 1 } }, "JOB_SUPERSEDED"],
  ]) {
    const { report, paths } = await run([{ ...ready(), ...change }], { wait: true });
    assert.equal(report.error.code, code);
    assert.deepEqual(paths, [setupPath]);
    assert(!JSON.stringify(report).includes("PRIVATE"));
  }
  const retired = Object.assign(new Error("PRIVATE"), {
    status: 409,
    code: "ACTIVE_RELEASE_REQUIRED",
  });
  assert.equal((await run([retired])).report.error.code, "RELEASE_NOT_ACTIVE");
});

test("an old status format or invalid proof shape cannot pass", async () => {
  for (const change of [
    { scope: { ...scope, environment: "production" } },
    { at: null },
    { at: Infinity },
    { ok: false },
    { content: { accepted: true, revision: "cms-12" } },
    { job: undefined },
    { job: { ...ready().job, hash: undefined } },
    { job: { ...ready().job, publication: null } },
    { checks: null },
    { delivery: undefined },
    { delivery: { delivered: 2, required: 2 } },
  ]) {
    const { report, paths } = await run([{ ...ready(), ...change }]);
    assert.equal(report.error.code, "INCOMPLETE_VERIFICATION_EVIDENCE");
    assert.deepEqual(paths, [setupPath]);
  }
});

test("verification binds every proof to the current job, hash, publication and release", async () => {
  for (const key of ["publication", "candidate"]) {
    for (const change of [
      { release: "other" },
      { generation: 7 },
      { hash: "b".repeat(64) },
      { publication: 4 },
      { jobId: "old-job" },
      { at: -1 },
      { status: "stale" },
      ...(key === "candidate" ? [{ target: url + "/" }, { at: 800 }] : []),
    ]) {
      const old = ready();
      Object.assign(old.checks[key], change);
      const { report, paths } = await run([old, { ...old, ok: true }]);
      assert.equal(report.error.code, "INCOMPLETE_VERIFICATION_EVIDENCE");
      assert.deepEqual(paths, [setupPath, "/checks/" + key]);
    }
  }
});

test("unconfigured signing and a response for another release fail closed", async () => {
  const unconfigured = await run([{ ...ready(), hasNotificationSecret: false }], { wait: true });
  assert.equal(unconfigured.report.error.code, "RECEIVERS_NOT_CONFIGURED");
  const mismatched = await run([{ ...ready(), release: "other" }]);
  assert.equal(mismatched.report.error.code, "INCOMPLETE_VERIFICATION_EVIDENCE");
});

test("receiver totals cannot hide missing, duplicate, wrong-job or failed acknowledgements", async () => {
  const { delivery } = ready();
  const [first, second] = delivery.receivers;
  for (const [change, code = "INCOMPLETE_VERIFICATION_EVIDENCE"] of [
    [{ jobId: "old-job" }],
    [{ release: "other" }],
    [{ publication: 4 }],
    [{ generation: 7 }],
    [{ receivers: [first] }],
    [{ receivers: [first, first] }],
    [{ delivered: 1 }],
    [{ receivers: [first, { ...second, at: undefined }] }],
    [{ receivers: [first, { ...second, code: "RECEIVER_REJECTED" }] }],
    [{ delivered: 1, receivers: [first, { ...second, status: "pending" }] }],
    [{ required: 0, delivered: 0, receivers: [] }, "RECEIVERS_NOT_CONFIGURED"],
    [
      {
        delivered: 1,
        receivers: [first, { ...second, status: "failed", code: "RECEIVER_REJECTED" }],
      },
      "DELIVERY_FAILED",
    ],
  ]) {
    const { report, paths } = await run([{ ...ready(), delivery: { ...delivery, ...change } }], {
      wait: true,
    });
    assert.equal(report.error.code, code);
    assert.deepEqual(paths, [setupPath]);
  }
});

test("waits for the last receiver before probing and resumes only the outstanding check", async () => {
  const waiting = ready();
  waiting.delivery.delivered = 1;
  waiting.delivery.receivers[1] = {
    ...waiting.delivery.receivers[1],
    status: "pending",
    attempts: 0,
    at: undefined,
  };
  waiting.checks.candidate = { status: "pending" };
  const first = await run([waiting]);
  assert.equal(first.report.error.code, "DELIVERY_PENDING");
  assert.equal(first.report.delivery.delivered, 1);
  assert.deepEqual(first.paths, [setupPath]);

  const previous = ready();
  previous.checks.candidate = { status: "failed", code: "CURRENT_STYLESHEET_LINK_NOT_FOUND" };
  const { paths, report } = await run([waiting, previous, { ...ready(), ok: true }, ready()], {
    wait: true,
  });
  assert.equal(report.ok, true);
  assert.deepEqual(paths, [setupPath, setupPath, "/checks/candidate", setupPath]);
});

test("protected candidates return a single actionable failure without retrying", async () => {
  const state = ready();
  const code = "WEBSITE_UNAVAILABLE_OR_PROTECTED";
  state.checks.candidate = { status: "failed", code, at: 950, target: url };
  const { paths, report } = await run([state, { ...state, ok: false, code }], { wait: true });
  assert.deepEqual(paths, [setupPath, "/checks/candidate"]);
  assert.equal(report.error.code, code);
  assert.match(report.next, /authorized/);
  assert.equal(report.ok, false);
});

test("the last status read catches replacement even if both sets of checks pass", async () => {
  const newer = ready();
  newer.generation++;
  newer.job.generation++;
  newer.delivery.generation++;
  newer.checks.publication.generation++;
  newer.checks.candidate.generation++;
  const { report } = await run([ready(), newer]);
  assert.equal(report.error.code, "JOB_SUPERSEDED");
  const invalidated = ready();
  invalidated.checks.candidate.status = "stale";
  assert.equal(
    (await run([ready(), invalidated])).report.error.code,
    "INCOMPLETE_VERIFICATION_EVIDENCE",
  );
});

test("a stalled probe times out with its last result, job ID and a safely quoted resume command", async () => {
  const state = ready();
  state.checks.candidate = { status: "pending" };
  const { report, calls } = await run([state, () => new Promise(() => {})], {
    wait: true,
    timeout: "1",
    directory: "team's app",
    api: "https://api.example",
    url: "https://preview.example/path'quoted",
  });
  assert.equal(report.error.code, "VERIFICATION_WAIT_TIMED_OUT");
  assert.equal(report.jobId, jobId);
  assert.equal(report.checks.publication.status, "passed");
  assert.equal(report.checks.candidate.status, "pending");
  assert.equal(calls.at(-1).signal.aborted, true);
  assert.equal(
    report.resume,
    String.raw`crosswind verify --scope agency/demo/staging --release build-1 --url 'https://preview.example/path'\''quoted' --directory 'team'\''s app' --api 'https://api.example' --wait --timeout 1 --json`,
  );
});

test("public evidence excludes credential-bearing URLs, response bodies and untrusted diagnostics", async () => {
  const state = ready();
  state.scope = { ...scope, private: "PRIVATE" };
  state.job.error = "PRIVATE";
  state.checks.publication.target = "https://example.test/style.css?sig=PRIVATE";
  state.delivery.receivers[0].url = "https://secret.example/hooks/PRIVATE";
  const { report } = await run([state, state]);
  assert(!JSON.stringify(report).includes("PRIVATE"));
  assert.equal(checkProgress(state.checks.publication).target, undefined);
  assert.equal(checkProgress({ target: "blob:https://example.com/PRIVATE" }).target, undefined);
  assert.equal(deliveryProgress(state.delivery).receivers[0].url, undefined);
  const failure = await run([Object.assign(new Error("PRIVATE"), { code: "PRIVATE" })]);
  assert.equal(failure.report.error.code, "VERIFICATION_REQUEST_FAILED");
  assert(!JSON.stringify(failure.report).includes("PRIVATE"));
});

test("unsafe candidate URLs and release IDs cannot trigger any requests", async () => {
  for (const target of [
    "https://user:pass@preview.example/",
    "https://preview.example/page?sig=PRIVATE",
    "https://preview.example/page#fragment",
    "http://preview.example",
    "https://127.0.0.1",
    "https://preview.example:444",
    "https://localhost",
    "https://preview.test",
    "https://preview.internal",
    "https://preview.invalid",
    "https://preview.local",
  ])
    await assert.rejects(run([], { url: target }), /INVALID_CANDIDATE_URL/);
  await assert.rejects(run([], { release: "../private" }), /INVALID_RELEASE/);
});

test("text output distinguishes checked HTML from a browser assertion", async () => {
  const { report, exitCode } = await run([ready(), ready()], { json: false });
  assert.equal(exitCode, undefined);
  assert.match(report, /agency\/demo\/staging/);
  assert.match(report, /2 of 2 delivered/);
  assert.match(report, /Candidate HTML and CSS · passed at/);
  assert.match(report, /browser/);
});
