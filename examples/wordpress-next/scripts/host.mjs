import { CssHost } from "@crosswindcss/host";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { once } from "node:events";
import { join } from "node:path";

// The local disk maps Host's internal object key to the public release path
// expected by the WordPress mirror. The route only reads immutable CSS.
export async function assets(dir, config, cleanup) {
  const origin = config.CROSSWIND_ASSET_ORIGIN;
  const root = join(dir, "css");
  const faults = {};
  const server = createServer(async (req, res) => {
    const match = /^\/studio\/notes\/staging\/([a-z0-9]+)\/([a-f0-9]{64}\.css)$/.exec(req.url);
    if (!match || req.method !== "GET") return res.writeHead(404).end();
    try {
      const css = await readFile(join(root, match[1], match[2]));
      res.writeHead(200, {
        "Content-Type": faults.mime ? "text/plain" : "text/css",
        "Cache-Control": "public, max-age=31536000, immutable",
      });
      if (faults.hash) css[0] ^= 1;
      res.end(css);
    } catch {
      res.writeHead(404).end();
    }
  });
  server.listen(Number(new URL(origin).port), "127.0.0.1");
  await once(server, "listening");
  cleanup.push(() => new Promise((resolve) => server.close(resolve)));
  const disk = () => ({
    async put(key, bytes) {
      const match = /^styles\/studio\/staging\/notes\/([a-z0-9]+)\/([a-f0-9]{64}\.css)$/.exec(key);
      if (!match) throw Error("Unexpected object key.");
      const [, release, file] = match;
      const path = join(root, release, file);
      await mkdir(join(root, release), { recursive: true });
      try {
        await writeFile(path, bytes, { flag: "wx" });
      } catch (error) {
        if (error.code !== "EEXIST" || !(await readFile(path)).equals(bytes)) throw error;
      }
      return { url: `${origin}/studio/notes/staging/${release}/${file}` };
    },
  });
  return { disk, faults };
}

export async function startHost(dir, config, disk, frontendUrl) {
  const host = await CssHost.open({
    data: join(dir, "host"),
    local: true,
    disk,
    log: (line) => {
      if (process.env.FIELD_DEBUG) console.log(line);
    },
  });
  try {
    await host.apply({
      agency: "studio",
      environments: [
        {
          id: "notes-staging",
          name: "staging",
          project: "notes",
          siteId: 1,
          contentUrl: config.CROSSWIND_CMS_URL + "/wp-json/crosswind/catalog",
          token: config.CROSSWIND_CATALOG_TOKEN,
          frontendUrl,
          storage: { driver: "local", url: config.CROSSWIND_ASSET_ORIGIN },
        },
      ],
    });
    await host.listen({ port: Number(new URL(config.CROSSWIND_WORKER_URL).port) });
    return host;
  } catch (e) {
    await host.close();
    throw e;
  }
}
