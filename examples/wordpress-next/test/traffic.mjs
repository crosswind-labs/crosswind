import { once } from "node:events";
import { createServer, request } from "node:http";

// Model one public hostname. Only this test can select its upstream, and
// only read requests reach the deployment. Receivers use their own URLs.
export async function traffic() {
  let active;
  const proxy = createServer((incoming, outgoing) => {
    if (!active || incoming.method !== "GET" || !/^\/[^/]/.test(incoming.url))
      return outgoing.writeHead(404).end();
    const upstream = request(active.url, { path: incoming.url }, (response) => {
      outgoing.writeHead(response.statusCode, response.headers);
      response.pipe(outgoing);
    });
    upstream.on("error", () => outgoing.writeHead(502).end());
    upstream.end();
  });
  proxy.listen(0, "127.0.0.1");
  await once(proxy, "listening");
  return {
    route(target) {
      active = target;
    },
    get live() {
      return { ...active, url: `http://127.0.0.1:${proxy.address().port}` };
    },
    close: () => new Promise((resolve) => proxy.close(resolve)),
  };
}
