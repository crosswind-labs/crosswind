import { spawn } from "node:child_process";
import { once } from "node:events";
import { join, delimiter } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { destination, lines, LocalError, writeChanged } from "./files.mjs";
import { projectFor, readInventory, selectInventory } from "./inventory.mjs";
import { stylesheet } from "./stylesheet.mjs";

export async function launch(command, cwd, signal, env = {}, json = false) {
  signal?.throwIfAborted();
  const child = spawn(command[0], command.slice(1), {
    cwd,
    stdio: json ? ["inherit", process.stderr, process.stderr] : "inherit",
    env: {
      ...process.env,
      PATH: [join(cwd, "node_modules/.bin"), process.env.PATH].join(delimiter),
      ...env,
    },
  });
  let grace;
  function stop() {
    child.kill(signal.reason === "SIGINT" ? "SIGINT" : "SIGTERM");
    grace = setTimeout(() => child.kill("SIGKILL"), 3000);
    grace.unref();
  }
  signal?.addEventListener("abort", stop, { once: true });
  try {
    const [code, killedBy] = await once(child, "exit");
    return code ?? (killedBy === "SIGINT" ? 130 : killedBy === "SIGTERM" ? 143 : 1);
  } finally {
    clearTimeout(grace);
    signal?.removeEventListener("abort", stop);
  }
}

export async function develop(options = {}) {
  const project = await projectFor(options);
  const { root, config } = project;
  const { devSource } = await stylesheet(project);
  if (!devSource)
    throw new LocalError(
      "CW_DEV_SOURCE",
      `Add an @source for .crosswind/dev.txt to ${config.css}. Run crosswind init --dry-run --css ${config.css} to see the relative path.`,
    );
  const file = await destination(root, ".crosswind/dev.txt");
  const finished = new AbortController();
  const signal = options.signal
    ? AbortSignal.any([finished.signal, options.signal])
    : finished.signal;
  let last, previous;
  async function refresh() {
    const { snapshot, source } = await readInventory(project, {
      fixture: options.fixture,
      signal,
      drafts: options.drafts,
    });
    if (source === "live" && last && snapshot.sourceSequence < last.sourceSequence)
      throw new LocalError("CW_STALE_INVENTORY", "The live source returned an older sequence.");
    const selection = await selectInventory(project, snapshot, undefined, signal);
    const next = lines(selection.candidates);
    if (source === "live") {
      if (previous && (snapshot.site !== previous.site || snapshot.siteId !== previous.siteId))
        throw new LocalError(
          "CW_SOURCE_CHANGED",
          "The live source changed its site or CMS installation. Check the connection.",
        );
      if (
        snapshot.sourceSequence === last?.sourceSequence &&
        (snapshot.contentRevision !== previous.contentRevision || next !== previous.feed)
      )
        throw new LocalError(
          "CW_SEQUENCE_CONFLICT",
          "The live source reused a sequence for different styles.",
        );
    }
    signal.throwIfAborted();
    const changed = await writeChanged(file, next);
    previous = {
      site: snapshot.site,
      siteId: snapshot.siteId,
      contentRevision: snapshot.contentRevision,
      feed: next,
    };
    const event = {
      ok: true,
      source,
      changed,
      count: selection.candidates.length,
      sourceSequence: snapshot.sourceSequence,
      refreshedAt: new Date().toISOString(),
    };
    if (!last || last.stale || changed) options.onRefresh?.(event);
    last = event;
    return event;
  }
  const first = await refresh();
  if (options.once) return { ...first, exitCode: 0 };
  const child = options.command?.length
    ? launch(options.command, root, signal, {}, options.json)
    : null;
  // A failed refresh keeps the previous file. Only an explicit fixture can
  // switch the source, and the child starts after the first valid inventory.
  let exitCode = 0,
    failure;
  const watcher = child
    ?.then(
      (code) => {
        exitCode = code;
      },
      (error) => {
        failure = error;
      },
    )
    .finally(() => finished.abort());
  while (!signal.aborted) {
    try {
      await delay(config.content.intervalMs ?? 1000, undefined, { signal });
      await refresh();
    } catch (error) {
      if (signal.aborted) break;
      if (!last.stale || last.reason !== error.message) {
        last = { ...last, ok: false, changed: false, stale: true, reason: error.message };
        options.onRefresh?.(last);
      }
    }
  }
  await watcher;
  if (failure) throw failure;
  return { ...last, exitCode };
}
