import { createServer } from "node:http";
import { once } from "node:events";
import { verifyWebhook } from "@crosswindcss/publisher/webhook";

// A distinct, signed destination that can refuse delivery. Keep a count of
// accepted events to catch accidental retries of successful destinations.
export async function receiver(secret) {
  const log = { down: false, accepted: [], attempts: 0 };
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks).toString();
    if (
      !verifyWebhook({
        body,
        secret,
        timestamp: req.headers["x-class-catalog-timestamp"],
        signature: req.headers["x-class-catalog-signature"],
      })
    )
      return res.writeHead(401).end();
    log.attempts++;
    if (log.down) return res.writeHead(422).end();
    const { release, hash } = JSON.parse(body);
    log.accepted.push({ release, hash });
    res.writeHead(200, { "Content-Type": "application/json" }).end('{"ok":true}');
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return {
    url: `http://127.0.0.1:${server.address().port}/api/crosswind`,
    log,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}
