import {
  bearer,
  classKeys,
  countedPages,
  document,
  endpoint,
  names,
  pageLimit,
  readPage,
  segment,
} from "@crosswindcss/cms/source";
export { readSnapshot, syncContent } from "@crosswindcss/cms";

export function contentful({
  space,
  environment = "master",
  accessToken,
  types,
  locale = "*",
  include = 2,
  region = "us",
  classFields,
  pageSize,
  fetch,
}) {
  if (
    !accessToken ||
    !["us", "eu"].includes(region) ||
    !Number.isInteger(include) ||
    include < 0 ||
    include > 10
  )
    throw new TypeError("Invalid Contentful delivery settings.");
  names(types, "Contentful root content types");
  const base = region === "eu" ? "https://cdn.eu.contentful.com" : "https://cdn.contentful.com";
  const path = `spaces/${segment(space)}/environments/${segment(environment)}/entries`;
  const fields = classKeys(classFields);
  const limit = pageLimit(pageSize);
  const blockType = (entry) => entry.sys?.contentType?.sys?.id;
  return async function* () {
    for (const type of types) {
      yield* countedPages(async (_page, skip) => {
        const url = endpoint(base, path, {
          content_type: type,
          order: "sys.id",
          locale,
          include,
          limit,
          skip,
        });
        const { data } = await readPage(url, { fetch, authorization: bearer(accessToken) });
        if (data.skip !== skip || !Array.isArray(data.items))
          throw new Error("Invalid Contentful entries page.");
        const entries = new Map(
          [...data.items, ...(data.includes?.Entry ?? [])].map((entry) => [entry.sys.id, entry]),
        );
        const linkedEntry = (node) =>
          node.sys?.type === "Link" && node.sys.linkType === "Entry" && entries.get(node.sys.id);
        const items = data.items.map((entry) => {
          if (blockType(entry) !== type) throw new Error("Unexpected Contentful root content type.");
          return document(
            { id: entry.sys.id, type, locale, content: entry.fields },
            { fields, blockType, linkedEntry },
          );
        });
        return { items, total: data.total };
      });
    }
  };
}
