import { html, parse } from "parse5";
import { verifyPublicCss } from "./public-css.mjs";

const maxHtmlBytes = 1024 * 1024;
const loginPath = /(?:^|\/)(?:wp-login\.php|log-?in|sign-?in|auth|oauth|sso)(?:$|[/?#])/i;
const loginTitle =
  /\b(?:log[\s-]?in|sign[\s-]?in|authentication required|access denied|unauthorized|forbidden|password protected|security checkpoint|just a moment)\b/i;

function protectedPage() {
  throw new Error("Check a public frontend page without redirects or authentication.");
}

async function readPage(url, fetcher, signal) {
  const response = await fetcher(url.href, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
    redirect: "error",
    credentials: "omit",
    cache: "no-store",
  });
  const { headers } = response;
  if (
    response.status !== 200 ||
    response.redirected ||
    (response.url && response.url !== url.href) ||
    headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase() !== "text/html" ||
    [
      "location",
      "refresh",
      "www-authenticate",
      "proxy-authenticate",
      "x-nextjs-redirect",
      "x-middleware-redirect",
    ].some((name) => headers.has(name)) ||
    ["cf-mitigated", "x-vercel-mitigated"].some(
      (name) => headers.get(name)?.toLowerCase() === "challenge",
    )
  ) {
    await response.body?.cancel();
    if (response.status !== 200) throw new Error(`Frontend returned HTTP ${response.status}.`);
    protectedPage();
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body ?? []) {
    size += chunk.byteLength;
    if (size > maxHtmlBytes) throw new Error("Frontend HTML exceeds the 1 MiB verification limit.");
    chunks.push(chunk);
  }
  return parse(Buffer.concat(chunks).toString("utf8"));
}

// Traverse only the active HTML tree. In particular, a template's content
// belongs to a separate document fragment and a script contains raw text.
function* nodes(root) {
  const stack = root.childNodes.slice().reverse();
  while (stack.length) {
    const node = stack.pop();
    if (node.nodeName === "#text") yield node;
    if (
      node.namespaceURI !== html.NS.HTML ||
      ["noscript", "script", "style", "template"].includes(node.tagName)
    )
      continue;
    yield node;
    for (let i = node.childNodes.length - 1; i >= 0; i--) stack.push(node.childNodes[i]);
  }
}

function inspect(document, url) {
  let base;
  const hrefs = [];
  const revisions = new Set();
  const pages = new Set();
  for (const node of nodes(document)) {
    const name = node.tagName;
    if (
      !["link", "base", "title", "h1", "form", "input", "meta", "html", "body", "main"].includes(
        name,
      )
    )
      continue;
    const attr = Object.fromEntries(node.attrs.map(({ name, value }) => [name, value]));
    if (name === "title" || name === "h1") {
      let heading = "";
      for (const part of nodes(node)) if (part.nodeName === "#text") heading += part.value;
      if (loginTitle.test(heading)) protectedPage();
    }
    if (
      (name === "input" &&
        (attr.type?.toLowerCase() === "password" ||
          /\b(?:username|current-password|one-time-code)\b/i.test(attr.autocomplete ?? ""))) ||
      (name === "form" && loginPath.test(attr.action ?? "")) ||
      (name === "meta" && attr["http-equiv"]?.trim().toLowerCase() === "refresh")
    )
      protectedPage();
    if (name === "base" && attr.href !== undefined) base ??= URL.parse(attr.href, url) ?? url;
    if (["html", "body", "main"].includes(name)) {
      if (Object.hasOwn(attr, "data-crosswind-revision"))
        revisions.add(attr["data-crosswind-revision"]);
      if (Object.hasOwn(attr, "data-crosswind-page-revision"))
        pages.add(attr["data-crosswind-page-revision"]);
      if (name === "main" && Object.hasOwn(attr, "data-revision"))
        revisions.add(attr["data-revision"]);
    }
    if (name !== "link" || !attr.href) continue;
    const rel = attr.rel?.toLowerCase().split(/[\t\n\f\r ]+/) ?? [];
    const media = attr.media?.trim().toLowerCase();
    const type = attr.type?.trim().toLowerCase();
    if (
      rel.includes("stylesheet") &&
      !rel.includes("alternate") &&
      !Object.hasOwn(attr, "disabled") &&
      (!media || media === "all" || media === "screen") &&
      (!type || type === "text/css")
    )
      hrefs.push(attr.href);
  }
  return {
    links: new Set(hrefs.map((href) => URL.parse(href, base ?? url)?.href)),
    revisions,
    pages,
  };
}

export async function observeFrontend({
  frontendUrl,
  environment,
  releases,
  manifests,
  fetcher,
  signal,
  requirePageRevision,
  pageRevision,
}) {
  const page = URL.parse(frontendUrl ?? environment.frontend_url);
  const originOf = (url) => URL.parse(url)?.origin;
  if (
    !page ||
    !["https:", "http:"].includes(page.protocol) ||
    page.username ||
    page.password ||
    page.hash ||
    loginPath.test(page.pathname)
  )
    protectedPage();
  const eligible = releases.filter(
    (release) =>
      originOf(environment.frontend_url) === page.origin ||
      release.frontend_urls.some((endpoint) => originOf(endpoint) === page.origin),
  );
  if (!eligible.length)
    throw new Error("Check a frontend origin registered for the active release.");
  const { links, revisions, pages } = inspect(await readPage(page, fetcher, signal), page);
  let observed;
  for (const manifest of manifests) {
    if (!eligible.some(({ release }) => release === manifest.release)) continue;
    // Publication already verified the origin object. A mirror is an independent
    // delivery path. Construct its URL from trusted fields, never from markup.
    const mirror = new URL(`/crosswind-assets/${manifest.release}/${manifest.hash}.css`, page).href;
    const mirrored = links.has(mirror);
    if (!mirrored && !links.has(new URL(manifest.cssUrl).href)) continue;
    if (mirrored && mirror !== manifest.cssUrl)
      await verifyPublicCss({ ...manifest, cssUrl: mirror }, { url: page.origin }, fetcher, signal);
    observed ??= {
      release: manifest.release,
      hash: manifest.hash,
      href: mirrored ? mirror : manifest.cssUrl,
    };
  }
  if (!observed)
    throw new Error(
      "The frontend did not link a newly published CSS file. Check its release and cache configuration.",
    );
  if (revisions.size && (revisions.size !== 1 || !revisions.has(manifests[0].contentRevision)))
    throw new Error(
      "The CSS is current but the page revision is stale or inconsistent. Revalidate the page and retry.",
    );
  // A page can change without a new style revision. When the caller supplies
  // its independent revision, the stylesheet or site marker cannot prove it.
  if (
    pageRevision !== undefined &&
    (typeof pageRevision !== "string" ||
      !pageRevision.trim() ||
      pages.size !== 1 ||
      !pages.has(pageRevision))
  )
    throw new Error(
      "The CSS is current but data-crosswind-page-revision is missing or stale. Revalidate the page and retry.",
    );
  if (!revisions.size && pageRevision === undefined && requirePageRevision)
    throw new Error(
      "The CSS is current. Render data-crosswind-revision on the page to verify its content.",
    );
  return {
    ...observed,
    content: revisions.size || pageRevision !== undefined ? "current" : "unverified",
    ...(revisions.size ? { contentRevision: manifests[0].contentRevision } : {}),
    ...(pageRevision !== undefined ? { pageRevision } : {}),
    checkedAt: new Date().toISOString(),
  };
}
