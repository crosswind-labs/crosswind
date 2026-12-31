import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { homedir, hostname } from "node:os";
import { constants } from "node:fs";
import { open, mkdir, chmod, lstat, rename, unlink } from "node:fs/promises";
import path from "node:path";
import {
  boundedBody,
  CloudClient,
  CloudError,
  serviceUrl,
} from "@crosswindcss/cloud";

const configDir = () =>
  path.resolve(
    process.env.CROSSWIND_CONFIG_DIR ??
      path.join(homedir(), ".config", "crosswind"),
  );
export async function readPrivateJson(file) {
  let handle;
  try {
    handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    const stat = await handle.stat();
    if (
      !stat.isFile() ||
      stat.size > 65536 ||
      (process.platform !== "win32" &&
        ((stat.mode & 0o077) !== 0 || stat.uid !== process.getuid()))
    )
      throw new CloudError("CREDENTIAL_FILE_MUST_BE_PRIVATE");
    const bytes = Buffer.alloc(65537);
    let size = 0;
    while (size < bytes.length) {
      const result = await handle.read(bytes, size, bytes.length - size, null);
      if (!result.bytesRead) break;
      size += result.bytesRead;
    }
    if (size > 65536) throw new CloudError("CREDENTIAL_FILE_TOO_LARGE");
    let value;
    try {
      value = JSON.parse(bytes.subarray(0, size).toString("utf8"));
    } catch {
      throw new CloudError("INVALID_CREDENTIAL_STORE");
    }
    if (
      value?.version !== 1 ||
      !value.sessions ||
      typeof value.sessions !== "object" ||
      Array.isArray(value.sessions)
    )
      throw new CloudError("INVALID_CREDENTIAL_STORE");
    return value;
  } catch (error) {
    if (error.code === "ENOENT") return { version: 1, sessions: {} };
    throw error;
  } finally {
    await handle?.close();
  }
}
export async function writePrivateJson(file, value) {
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const parent = await lstat(path.dirname(file));
  if (parent.isSymbolicLink() || !parent.isDirectory())
    throw new CloudError("UNSAFE_CREDENTIAL_DIRECTORY");
  if (process.platform !== "win32") {
    if (parent.uid !== process.getuid())
      throw new CloudError("UNSAFE_CREDENTIAL_DIRECTORY");
    await chmod(path.dirname(file), 0o700);
  }
  const temporary = `${file}.${randomBytes(8).toString("hex")}.tmp`;
  try {
    const handle = await open(temporary, "wx", 0o600);
    try {
      await handle.writeFile(JSON.stringify(value, null, 2) + "\n");
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(temporary, file);
  } catch (error) {
    await unlink(temporary).catch(() => {});
    throw error;
  }
}
export async function authStore() {
  return readPrivateJson(path.join(configDir(), "auth.json"));
}
export async function saveAuth(value) {
  await writePrivateJson(path.join(configDir(), "auth.json"), value);
}
function openBrowser(url) {
  const executable =
    process.platform === "darwin"
      ? "open"
      : process.platform === "win32"
        ? "rundll32"
        : "xdg-open";
  const args =
    process.platform === "win32" ? ["url.dll,FileProtocolHandler", url] : [url];
  const child = spawn(executable, args, {
    stdio: "ignore",
    detached: true,
    shell: false,
  });
  child.on("error", () => {});
  child.unref();
}
export async function login({
  dashboardUrl,
  noBrowser = false,
  output = console.error,
  timeoutMs = 600000,
}) {
  const dashboard = serviceUrl(dashboardUrl);
  if (new URL(dashboard).pathname !== "/")
    throw new CloudError("DASHBOARD_ORIGIN_REQUIRED");
  const metadata = await fetch(`${dashboard}/auth/cli/config`, {
    redirect: "error",
    signal: AbortSignal.timeout(10000),
  });
  const config = JSON.parse(
    (await boundedBody(metadata, 4096)).toString("utf8"),
  );
  if (!metadata.ok || config.protocol !== 1)
    throw new CloudError("CLI_LOGIN_UNAVAILABLE");
  const apiUrl = serviceUrl(config.apiUrl);
  if (
    new URL(dashboard).protocol === "https:" &&
    new URL(apiUrl).protocol !== "https:"
  )
    throw new CloudError("UNSAFE_API_URL");
  const verifier = randomBytes(32).toString("base64url"),
    state = randomBytes(32).toString("base64url"),
    challenge = createHash("sha256").update(verifier).digest("base64url");
  let complete, fail;
  const callback = new Promise((resolve, reject) => {
    complete = resolve;
    fail = reject;
  });
  // Install the rejection handler before opening the browser.
  callback.catch(() => {});
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (
      req.method !== "GET" ||
      url.pathname !== "/callback" ||
      url.searchParams.get("state") !== state
    ) {
      res.writeHead(400);
      res.end("Invalid login callback");
      return;
    }
    if (url.searchParams.has("error")) {
      res.writeHead(200);
      res.end("Login cancelled. Return to your terminal.");
      fail(new CloudError("LOGIN_CANCELLED"));
      return;
    }
    const code = url.searchParams.get("code");
    if (!/^[A-Za-z0-9_-]{43}$/.test(code ?? "")) {
      res.writeHead(400);
      res.end("Invalid login callback");
      return;
    }
    res.writeHead(200, {
      "content-type": "text/plain; charset=utf-8",
      "cache-control": "no-store",
      "referrer-policy": "no-referrer",
      "content-security-policy": "default-src 'none'; frame-ancestors 'none'",
    });
    res.end(
      "Browser approval received. Return to your terminal to check sign-in.",
    );
    complete(code);
  });
  server.requestTimeout = 10000;
  server.headersTimeout = 10000;
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const redirectUri = `http://127.0.0.1:${server.address().port}/callback`;
  const target = new URL(`${dashboard}/auth/cli`);
  target.search = new URLSearchParams({
    redirect_uri: redirectUri,
    state,
    code_challenge: challenge,
    label: `Crosswind CLI on ${hostname()}`.slice(0, 80),
  }).toString();
  const timeout = setTimeout(
    () => fail(new CloudError("LOGIN_TIMED_OUT")),
    timeoutMs,
  );
  const interrupt = () => fail(new CloudError("LOGIN_CANCELLED"));
  process.once("SIGINT", interrupt);
  try {
    output(
      `Open this URL to sign in:\n${target.href}\nCompare code: ${challenge.slice(0, 6).toUpperCase()}`,
    );
    if (!noBrowser) openBrowser(target.href);
    const code = await callback;
    const client = new CloudClient({ apiUrl });
    const session = await client.request("/v1/cli/exchange", {
      method: "POST",
      body: { code, verifier, redirectUri },
    });
    if (
      typeof session.token !== "string" ||
      !session.token.startsWith(`cwu_${session.tokenId}.`) ||
      !/^[a-f0-9]{32}$/.test(session.tokenId ?? "") ||
      !Number.isSafeInteger(session.expiresAt) ||
      session.expiresAt <= Date.now()
    )
      throw new CloudError("INVALID_LOGIN_RESPONSE");
    try {
      const store = await authStore();
      store.sessions[apiUrl] = { ...session, dashboardUrl: dashboard };
      store.lastDashboard = dashboard;
      store.lastApi = apiUrl;
      await saveAuth(store);
    } catch (error) {
      await new CloudClient({ apiUrl, token: session.token })
        .request(`/v1/cli/sessions/${session.tokenId}`, { method: "DELETE" })
        .catch(() => {});
      throw error;
    }
    return { signedIn: true, apiUrl, expiresAt: session.expiresAt };
  } finally {
    clearTimeout(timeout);
    process.removeListener("SIGINT", interrupt);
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}
export async function tokenFor(apiUrl) {
  if (process.env.CROSSWIND_TOKEN) return process.env.CROSSWIND_TOKEN;
  const store = await authStore(),
    session = store.sessions?.[serviceUrl(apiUrl)];
  if (!session || session.expiresAt <= Date.now())
    throw new CloudError("LOGIN_REQUIRED: run crosswind login");
  return session.token;
}
