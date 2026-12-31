import path from "node:path";
import { CssHost, HostError } from "./host.mjs";

const usage = `Usage: crosswind-host <command> [--data=DIR] [--local]

  serve                Run the HTTP service and publication queue
                       (--port and --bind override host.json)
  apply                Read a host configuration (JSON, with secrets) from stdin
  status               Print environments, active releases and recent jobs
  connector ROUTE      Operator call; JSON request on stdin, JSON reply on stdout
                       (releases, publish, releases/ENV/RELEASE, retry, frontends, retire, activate)

The data directory defaults to $CROSSWIND_DATA or ./data.`;

async function stdin() {
  if (process.stdin.isTTY) return undefined;
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  const text = Buffer.concat(chunks).toString("utf8").trim();
  return text ? JSON.parse(text) : undefined;
}

export async function main(args = process.argv.slice(2)) {
  const flag = (name) => args.find((value) => value.startsWith(`--${name}=`))?.slice(name.length + 3);
  const [command, route] = args.filter((value) => !value.startsWith("--"));
  if (!command || command === "help") return console.log(usage);
  const data = path.resolve(flag("data") ?? process.env.CROSSWIND_DATA ?? "data");
  const host = await CssHost.open({ data, local: args.includes("--local") });
  const print = (value) => console.log(JSON.stringify(value, null, 2));
  if (command === "serve") {
    const address = await host.listen({
      ...(flag("port") ? { port: Number(flag("port")) } : {}),
      ...(flag("bind") ? { bind: flag("bind") } : {}),
    });
    console.log(JSON.stringify({ event: "listening", address: `${address.address}:${address.port}` }));
    for (const signal of ["SIGINT", "SIGTERM"])
      process.once(signal, () => void host.close().then(() => process.exit(0)));
    return;
  }
  try {
    if (command === "apply") print(await host.apply((await stdin()) ?? {}));
    else if (command === "status") print(await host.status());
    else if (command === "connector") {
      if (!route) throw new Error(usage);
      print(await host.connector(route, await stdin(), { trusted: true }));
    } else throw new Error(usage);
  } catch (error) {
    console.error(JSON.stringify({ error: error.message, status: error instanceof HostError ? error.status : 400 }));
    process.exitCode = 1;
  } finally {
    await host.close();
  }
}
