import { execFile } from "node:child_process";
import { createServer } from "node:http";
import { cp, mkdir, mkdtemp, readFile, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { parseCatalog, parseInventory } from "@crosswindcss/protocol";
import { LocalError, readJson, writeChanged } from "./files.mjs";
import { projectFor, selectInventory } from "./inventory.mjs";
import { styles } from "./stylesheet.mjs";
import { panel } from "./panel.mjs";

const template = fileURLToPath(new URL("../demo/", import.meta.url));
const execute = promisify(execFile);
const pages = ["home", "about"];
const edits = ["hero", "faq", "empty", "spacing", "rename", "undo", "reset"];

async function install(root, options) {
  await cp(template, root, {
    recursive: true,
    filter: (path) => !["node_modules", ".crosswind"].includes(path.split(/[/\\]/).at(-1)),
  });
  await rename(join(root, "lock.json"), join(root, "package-lock.json"));
  const npm =
    process.platform === "win32"
      ? [process.execPath, join(dirname(process.execPath), "node_modules/npm/bin/npm-cli.js")]
      : ["npm"];
  try {
    await execute(
      npm[0],
      [
        ...npm.slice(1),
        "ci",
        "--ignore-scripts",
        "--no-audit",
        "--no-fund",
        ...(options.offline ? ["--offline"] : []),
      ],
      { cwd: root, timeout: 120_000, signal: options.signal },
    );
  } catch {
    options.signal?.throwIfAborted();
    throw new LocalError(
      "CW_DEMO_INSTALL",
      options.offline
        ? "The example needs cached Tailwind packages. Run demo once with registry access."
        : "Could not install the pinned example dependencies. Check npm and your registry connection.",
    );
  }
}

function change(documents, page, edit) {
  const updated = structuredClone(documents);
  const doc = updated.find((item) => item.id === page);
  if (edit === "spacing") doc.candidates = doc.candidates.length ? [] : ["lg:py-24"];
  else if (edit === "empty") doc.blocks = [];
  else doc.blocks = [edit === "rename" ? "heroFeature" : edit];
  return updated;
}

function difference(before, after) {
  const added = [...after.keys()].filter((key) => !before.has(key)).sort();
  const removed = [...before.keys()].filter((key) => !after.has(key)).sort();
  return { added, removed };
}

// Only the bundled renderer runs here. A project's preview uses its chosen
// renderer command. Never execute arbitrary project files during analysis.
async function example(root, signal) {
  const project = await projectFor({ directory: root });
  const catalog = parseCatalog(await readJson(join(root, "catalog.json")));
  const original = parseInventory(await readJson(join(root, "content.json")));
  const { blocks } = await import(pathToFileURL(join(root, "src/blocks.js")));
  const { Shell } = await import(pathToFileURL(join(root, "src/shell.js")));
  const history = [];
  const assets = new Map();
  let current;
  async function render(snapshot) {
    const selection = await selectInventory(project, snapshot, catalog);
    const result = await styles(project, catalog, selection, { signal });
    const { css, rules } = result;
    const views = Object.fromEntries(
      snapshot.documents.map((doc) => {
        const block = doc.blocks[0];
        const body = block ? blocks[block]() : "<p>Choose a block to fill this page.</p>";
        return [
          doc.id,
          Shell(doc.id, `<div id="spacing" class="${doc.candidates.join(" ")}">${body}</div>`),
        ];
      }),
    );
    const metrics = result.report.builds.selected;
    assets.set(metrics.hash, css);
    return {
      views,
      snapshot,
      selection,
      metrics,
      rules,
      build: catalog.fingerprint.slice(0, 10),
      diff: {
        ...difference(current?.rules ?? rules, rules),
        entries: difference(
          new Set(current?.selection.entries ?? selection.entries),
          new Set(selection.entries),
        ),
        gzip: metrics.gzipBytes - (current?.metrics.gzipBytes ?? metrics.gzipBytes),
      },
    };
  }
  current = await render(original);
  async function editPage(page, edit) {
    if (edit === "undo" && !history.length) return;
    const documents =
      edit === "undo"
        ? history.at(-1)
        : edit === "reset"
          ? original.documents
          : change(current.snapshot.documents, page, edit);
    const seq = current.snapshot.sourceSequence + 1;
    const snapshot = parseInventory({
      ...original,
      documents,
      sourceSequence: seq,
      contentRevision: `edit-${seq}`,
    });
    const next = await render(snapshot);
    await writeChanged(join(root, "content.json"), JSON.stringify(snapshot, null, 2) + "\n");
    if (edit === "undo") history.pop();
    else {
      history.push(current.snapshot.documents);
      if (history.length > 50) history.shift();
    }
    current = next;
  }
  const css = await readFile(new URL("./panel.css", import.meta.url), "utf8");
  let busy = false;
  return async function respond(req, res) {
    const send = (status, text, type = "text/plain") => {
      res.writeHead(status, {
        "Content-Type": type + "; charset=utf-8",
        "Cache-Control": "no-store",
        "Content-Security-Policy":
          "default-src 'none'; style-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
      });
      res.end(text);
    };
    const host = `127.0.0.1:${req.socket.localPort}`;
    if (req.headers.host !== host) return send(403, "Use the printed loopback address.");
    const path = req.url.split("?")[0];
    if (path === "/panel.css") return send(200, css, "text/css");
    const hash = path.match(/^\/([a-f0-9]{64})\.css$/)?.[1];
    if (assets.has(hash)) return send(200, assets.get(hash), "text/css");
    const [, page = "home", edit, extra] = (path === "/" ? "/home" : path).split("/");
    if (!pages.includes(page) || extra !== undefined) return send(404, "Unknown page.");
    let error;
    if (req.method === "POST" && edits.includes(edit)) {
      if (req.headers.origin !== `http://${host}`) return send(403, "Use the local controls.");
      if (busy) return send(409, "A save is in progress. Try again.");
      busy = true;
      try {
        await editPage(page, edit);
        res.writeHead(303, { Location: "/" + page });
        return res.end();
      } catch (cause) {
        error =
          cause instanceof LocalError ? `${cause.code}  ${cause.message}` : "The edit failed.";
      } finally {
        busy = false;
      }
    } else if (req.method !== "GET" || edit) return send(405, "Use the local controls.");
    send(error ? 422 : 200, panel(current, page, history.length, error), "text/html");
  };
}

export async function demo(options = {}) {
  const temporary = !options.output;
  const root = temporary
    ? await mkdtemp(join(tmpdir(), "crosswind-demo-"))
    : resolve(options.output);
  if (!temporary) await mkdir(root);
  let server;
  try {
    options.onProgress?.({ directory: root, phase: "install", version: "4.3.5" });
    await install(root, options);
    const respond = await example(root, options.signal);
    server = createServer((req, res) =>
      respond(req, res).catch(() => res.writeHead(500).end("Preview error.")),
    );
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(options.port ?? 0, "127.0.0.1", resolve);
    });
    options.signal?.throwIfAborted();
    options.onProgress?.({
      directory: root,
      phase: "ready",
      url: `http://127.0.0.1:${server.address().port}`,
    });
    await new Promise((resolve) =>
      options.signal?.addEventListener("abort", resolve, { once: true }),
    );
  } finally {
    if (server?.listening)
      await new Promise((resolve) => {
        server.close(resolve);
        server.closeAllConnections();
      });
    if (temporary) await rm(root, { recursive: true, force: true });
  }
}
