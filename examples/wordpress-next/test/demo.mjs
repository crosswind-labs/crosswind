import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { until } from "../scripts/process.mjs";

// Exercise the command an editor actually starts. npm can forward the
// terminal's interrupt again while the child is disposing its resources.
export async function interactiveDemo() {
  const child = spawn("npm", ["run", "demo"], {
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const closed = once(child, "close");
  let output = "";
  for (const stream of [child.stdout, child.stderr])
    stream.on("data", (chunk) => {
      output = (output + chunk).slice(-4000);
    });

  function stop() {
    if (child.exitCode === null && !child.signalCode) process.kill(-child.pid, "SIGINT");
  }
  let directory;
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  try {
    await until(
      () => {
        if (child.exitCode !== null || child.signalCode) throw Error("Demo exited during startup.");
        return output.includes("Press Ctrl+C");
      },
      "the demo start instructions",
      180_000,
    );
    const url = /Open (http:\/\/127\.0\.0\.1:\d+\/coast)/.exec(output)?.[1];
    directory = /password is in (.+)\/editor-password/.exec(output)?.[1];
    assert.ok(url && directory && existsSync(directory + "/editor-password"));
    const response = await fetch(url);
    assert.equal(response.status, 200);
    assert.match(await response.text(), /\/crosswind-assets\//);
  } finally {
    stop();
    await closed;
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
  }
  assert.equal(existsSync(directory), false, "Ctrl+C removes the WordPress copy and credentials");
}
