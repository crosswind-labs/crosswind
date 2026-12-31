import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";

export async function until(read, label, ms = 30_000) {
  const end = Date.now() + ms;
  do {
    const result = await read();
    if (result) return result;
    await sleep(150);
  } while (Date.now() < end);
  throw Error("Timed out waiting for " + label);
}

export async function port() {
  const socket = createServer();
  socket.listen(0, "127.0.0.1");
  await once(socket, "listening");
  const number = socket.address().port;
  await new Promise((resolve) => socket.close(resolve));
  return number;
}

export async function run(command, args, env = {}, input) {
  const child = spawn(command, args, {
    env: { ...process.env, ...env },
    stdio: ["pipe", "pipe", "inherit"],
  });
  let output = "";
  child.stdout.setEncoding("utf8").on("data", (part) => {
    output += part;
  });
  child.stdin.end(input);
  const [code] = await once(child, "close");
  if (code !== 0) throw Error(`${command} failed (${code}).\n${output.slice(-1600)}`);
  return output.trim();
}

export async function serve(command, args, env, url, { quiet = false } = {}) {
  const child = spawn(command, args, {
    env: { ...process.env, ...env },
    detached: true,
    stdio: quiet ? ["ignore", "ignore", "pipe"] : "inherit",
  });
  let log = "";
  child.stderr?.on("data", (chunk) => {
    log = (log + chunk).slice(-2500);
  });
  const stop = async () => {
    if (child.exitCode !== null || child.signalCode) return;
    const exit = once(child, "exit");
    process.kill(-child.pid, "SIGTERM");
    await exit;
  };
  try {
    await until(async () => {
      if (child.exitCode !== null) throw Error(command + " exited during startup.\n" + log);
      const response = await fetch(url, {
        signal: AbortSignal.timeout(1200),
        redirect: "manual",
      }).catch(() => null);
      if (!response) return false;
      await response.body?.cancel();
      if (response.status >= 500) throw Error("Server error at " + url + "\n" + log);
      return true;
    }, url);
    return stop;
  } catch (error) {
    await stop();
    throw error;
  }
}
