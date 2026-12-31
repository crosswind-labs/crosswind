// Two releases, one WordPress mirror and a controllable Cloud worker.
// Only the signed receiver and build script should call the manifest API.
import { createHash, createHmac } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";

const scope = { org: "agency", site: "example", environment: "staging" };
const release = "release-B";
const secret = "fixture-notification-secret-".repeat(2);
const token = createHmac("sha256", secret).update("crosswind-wordpress-delivery-v1").digest("hex");
const mirror = "/wp-content/uploads/crosswind-managed";

export async function listen(server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return server.address().port;
}

export async function startFixture() {
  const state = {
    revision: 1,
    title: "Original",
    reads: 0,
    mirrorDown: false,
    removed: false,
    purges: [],
  };
  const files = new Map();
  let pointer = null;
  let published;
  const service = createServer(async (req, res) => {
    const json = (value) =>
      res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(value));
    const revision = `managed-${state.revision}`;
    if (req.url === "/page") {
      return json(
        state.removed
          ? null
          : {
              data: { title: state.title },
              pageRevision: state.title,
              styleRevision: revision,
              visibility: "public",
              cache: { identity: "post-42", accessRevision: "public-1" },
            },
      );
    }
    if (req.url === `/v1/orgs/agency/sites/example/environments/staging/manifests/${release}`) {
      state.reads++;
      if (req.headers.authorization !== "Bearer fixture-read") return res.writeHead(401).end();
      return json(published);
    }
    if (req.url === `/wp-json/crosswind/catalog/delivery/${release}`) {
      if (req.headers["x-crosswind-token"] !== token) return res.writeHead(401).end();
      if (req.method === "POST") {
        if (state.mirrorDown) return res.writeHead(503).end();
        let body = "";
        for await (const chunk of req) body += chunk;
        const next = JSON.parse(body);
        if (next.hash !== published.hash || next.contentRevision !== revision)
          return res.writeHead(409).end();
        files.set(
          `${mirror}/${release}/${next.hash}.css`,
          files.get(new URL(next.cssUrl).pathname),
        );
        pointer = next;
      }
      return json({ revision, manifest: pointer, assetBase: origin + mirror });
    }
    if (req.url.startsWith("/purge/")) {
      state.purges.push(req.url);
      return json({ ok: true });
    }
    if (!files.has(req.url) || (state.mirrorDown && req.url.startsWith(mirror)))
      return res.writeHead(404).end();
    if (req.headers.cookie || req.headers.authorization || req.headers["x-crosswind-token"])
      return res.writeHead(403).end();
    res.writeHead(200, { "Content-Type": "text/css" }).end(files.get(req.url));
  });
  const origin = `http://127.0.0.1:${await listen(service)}`;
  const digest = (css) => createHash("sha256").update(css).digest("hex");
  const previous = ".hero{padding:4px}";
  const oldPath = `/release-A/${digest(previous)}.css`;
  files.set(mirror + oldPath, previous);

  function publish(css) {
    const hash = digest(css);
    const path = `/agency/example/staging/${release}/${hash}.css`;
    files.set(path, css);
    published = {
      version: 1,
      site: scope.site,
      release,
      publication: state.revision,
      generation: state.revision,
      contentRevision: `managed-${state.revision}`,
      publishedAt: 1,
      bytes: Buffer.byteLength(css),
      gzipBytes: 32,
      cssUrl: origin + path,
      hash,
    };
    return `/crosswind-assets/${release}/${hash}.css`;
  }

  function notify(app, target = release) {
    const body = JSON.stringify({
      version: 1,
      event: "crosswind.manifest.published",
      scope,
      manifest: { site: scope.site, release: target, generation: 1 },
    });
    const timestamp = String(Math.floor(Date.now() / 1000));
    const signature = createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex");
    return fetch(app + "/api/crosswind", {
      method: "POST",
      body,
      headers: {
        "Content-Type": "application/json",
        "X-Crosswind-Timestamp": timestamp,
        "X-Crosswind-Signature": "v1=" + signature,
      },
    });
  }
  return {
    state,
    notify,
    publish,
    previous,
    oldHref: "/crosswind-assets" + oldPath,
    close() {
      service.close();
      service.closeAllConnections();
    },
    env: {
      CROSSWIND_API_URL: origin,
      CROSSWIND_ASSET_ORIGIN: origin,
      CROSSWIND_CMS_URL: origin,
      CROSSWIND_RELEASE: release,
      CROSSWIND_READ_TOKEN: "fixture-read",
      CROSSWIND_NOTIFICATION_SECRET: secret,
    },
  };
}
