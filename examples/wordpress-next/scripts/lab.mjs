import { randomBytes } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compileRelease } from "./compiler.mjs";
import { startHost, assets } from "./host.mjs";
import { wordpress } from "./wordpress.mjs";
import { run, serve, until, port } from "./process.mjs";

const secret = () => randomBytes(32).toString("hex");
const origin = async () => `http://127.0.0.1:${await port()}`;
const environment = "notes-staging";
export const fixture = JSON.parse(await readFile("fixtures/pages.json", "utf8"));

export async function lab(scenario) {
  const cleanup = [];
  const dir = await mkdtemp(join(tmpdir(), "crosswind-field-"));
  cleanup.push(() => rm(dir, { recursive: true, force: true }));
  const onceStopped = new AbortController();
  const stop = () => onceStopped.abort();
  // A terminal and npm can both forward the same interrupt. Stay subscribed
  // until every detached process and the temporary database have stopped.
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  try {
    const live = await origin(),
      preview = await origin(),
      source = await origin();
    const env = {
      FIELD_LOCAL: "1",
      NEXT_TELEMETRY_DISABLED: "1",
      CROSSWIND_ORG: "studio",
      CROSSWIND_SITE: "notes",
      CROSSWIND_ENVIRONMENT: "staging",
      CROSSWIND_TRANSPORT: "host",
      CROSSWIND_CMS_URL: await origin(),
      CROSSWIND_ASSET_ORIGIN: await origin(),
      CROSSWIND_WORKER_URL: (await origin()) + "/api/events/studio/notes-staging",
      CROSSWIND_NOTIFICATION_SECRET: secret(),
      CROSSWIND_CATALOG_TOKEN: secret(),
      FIELD_REVALIDATE_URL: source + "/api/revalidate",
      FIELD_REVALIDATE_TOKEN: secret(),
    };
    console.log("Installing WordPress in a disposable database.");
    const { wp, root } = await wordpress(dir, env, cleanup);
    const { disk, faults } = await assets(dir, env, cleanup);
    let host;
    const resume = async () => {
      host = await startHost(dir, env, disk, live);
    };
    const pause = async () => {
      await host?.close();
      host = undefined;
    };
    await resume();
    cleanup.push(pause);
    const command = (route, value) =>
      host.connector(route, value && { environment, ...value }, { trusted: true });
    const state = (release) => command(`releases/${environment}/${release}`);
    const latest = async (release) =>
      (await host.status({ verify: false })).jobs.find((job) => job.current && job.release === release);
    const wait = async (release, delivered = true) => {
      try {
        return await until(async () => {
          const current = await state(release);
          if (current.failed || (delivered && current.delivery?.status === "failed"))
            throw Error((await latest(release))?.error || "Publication failed.");
          return (
            current.ready &&
            (!delivered ||
              (current.jobs[0].status === "succeeded" &&
                current.delivery.status === "acknowledged")) &&
            current
          );
        }, "release " + release);
      } catch (error) {
        const job = await latest(release);
        if (job) console.error({ release, job: job.id, phase: job.phase, status: job.status });
        throw error;
      }
    };
    async function deploy(name, url, release) {
      const config = {
        ...env,
        FIELD_BUILD: name,
        CROSSWIND_TRANSPORT: release ? "host" : "source",
        CROSSWIND_RELEASE: release ?? "",
      };
      console.log("Building " + name + " with Next.js.");
      await run("npm", ["run", "build"], config);
      const id = (await readFile(`.next-${name}/BUILD_ID`, "utf8")).trim();
      const stop = await serve(
        process.execPath,
        ["node_modules/next/dist/bin/next", "start", "-H", "127.0.0.1", "-p", new URL(url).port],
        config,
        url,
      );
      cleanup.push(stop);
      return { name, id, url, release, stop };
    }
    let seeded = false;
    async function publish(name, url, legacy = false, additional = []) {
      const artifact = await compileRelease({ legacy });
      const release = artifact.release;
      await command("releases", { artifact, frontendUrls: [], publish: seeded });
      if (!seeded) {
        await save(fixture);
        if ((await status()).pending) await wp("retry");
        if ((await status()).pending)
          throw Error("Initial inventory is still in the WordPress outbox.");
        seeded = true;
      }
      await wait(release, false);
      const site = await deploy(name, url, release);
      await command("frontends", { release, urls: [url + "/api/crosswind", ...additional] });
      await command("publish", {});
      await wait(release);
      return site;
    }
    const save = (updates) => wp("save", updates);
    const status = async () => JSON.parse(await wp("status"));
    const inspect = async (path) => {
      const response = await fetch(env.CROSSWIND_CMS_URL + "/wp-json/crosswind/catalog" + path, {
        redirect: "error",
        headers: { "X-Crosswind-Token": env.CROSSWIND_CATALOG_TOKEN },
      });
      if (!response.ok) throw Error("Catalog read failed with HTTP " + response.status);
      return response.json();
    };
    await scenario({
      env,
      dir,
      root,
      live,
      preview,
      source,
      wp,
      save,
      status,
      inspect,
      state,
      latest,
      wait,
      command,
      deploy,
      publish,
      pause,
      resume,
      faults,
      signal: onceStopped.signal,
    });
  } finally {
    const errors = [];
    for (const close of cleanup.reverse())
      try {
        await close();
      } catch (error) {
        errors.push(error);
      }
    process.removeListener("SIGINT", stop);
    process.removeListener("SIGTERM", stop);
    if (errors.length) throw new AggregateError(errors, "Local process cleanup failed.");
  }
}
