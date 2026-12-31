import { CloudClient, receiveManagedNotification, scopePath, serviceUrl } from "./index.mjs";
import { hostTransport } from "./host-transport.mjs";

/** Choose the expected sender at setup. Never guess the protocol from incoming data. */
export function createTransport(options) {
  const { transport = "cloud", scope, release } = options;
  scopePath(scope);
  if (typeof release !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$/.test(release))
    throw new TypeError("Set a valid Crosswind release.");
  const binding = { ...options, scope: Object.freeze({ ...scope }) };
  const host = transport === "host";
  if (!host && transport !== "cloud") throw new TypeError("Choose a host or cloud transport.");
  const client = host ? hostTransport(binding) : cloudTransport(binding);
  return {
    readManifest: client.readManifest,
    receive(request) {
      const other = host ? "x-crosswind" : "x-class-catalog";
      if (request.headers.has(other + "-signature") || request.headers.has(other + "-timestamp"))
        return Promise.resolve(
          new Response(
            `Receiver expects ${transport} notifications. Check the sender and transport setting.`,
            { status: 409 },
          ),
        );
      return client.receive(request);
    },
  };
}

function cloudTransport({
  apiUrl,
  scope,
  release,
  assetOrigin,
  readToken,
  catalogToken,
  catalogUrl,
  notificationSecret,
  previousNotificationSecret,
  revalidate = () => {},
  fetch,
}) {
  if (
    !readToken ||
    catalogToken !== undefined ||
    catalogUrl !== undefined ||
    typeof notificationSecret !== "string" ||
    notificationSecret.length < 32 ||
    (previousNotificationSecret !== undefined &&
      (typeof previousNotificationSecret !== "string" || previousNotificationSecret.length < 32))
  ) {
    throw new Error(
      "Cloud needs a read credential and receiver signing secret. For a Host catalog set transport to host.",
    );
  }
  const origin = serviceUrl(assetOrigin);
  const client = new CloudClient({ apiUrl, scope, token: readToken, fetch });
  const readManifest = (options) => client.manifest(release, origin, options);
  const receive = (request) =>
    receiveManagedNotification(request, {
      secret: notificationSecret,
      previousSecret: previousNotificationSecret,
      scope,
      release,
      assetOrigin: origin,
      readManifest,
      revalidate,
    });
  return { readManifest, receive };
}

export function createFrontend(options) {
  const { readManifest, receive } = createTransport(options);
  const stylesheet = async () => ({ rel: "stylesheet", href: (await readManifest()).cssUrl });
  return { stylesheet, receive };
}

/** Adapt a stylesheet read and signed receiver to routes that receive a Web Request in a context. */
export function createPageHandlers(options) {
  const { stylesheet, receive } = createFrontend(options);
  return {
    load: async () => ({ crosswind: await stylesheet() }),
    handle: ({ request }) => receive(request),
  };
}
