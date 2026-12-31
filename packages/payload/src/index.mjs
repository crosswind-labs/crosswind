import {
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

export function payload({
  apiUrl,
  collections,
  authorization,
  locale,
  depth = 0,
  classFields,
  pageSize,
  fetch,
}) {
  names(collections, "Payload collection slugs").forEach(segment);
  if (!Number.isSafeInteger(depth) || depth < 0)
    throw new TypeError("Invalid Payload relationship depth.");
  const visible = (node) => node._status === undefined || node._status === "published";
  const options = { fields: classKeys(classFields), blockType: (node) => node.blockType, visible };
  const limit = pageLimit(pageSize);
  return async function* () {
    for (const type of collections) {
      const pages = countedPages(async (page) => {
        const url = endpoint(apiUrl, type, { draft: false, depth, locale, limit, page, sort: "id" });
        const { data } = await readPage(url, { fetch, authorization });
        if (data.page !== page) throw new Error("Invalid Payload collection page.");
        return { items: data.docs, total: data.totalDocs };
      });
      for await (const item of pages) {
        // Collections without drafts have no _status. Some read roles can also see never-published docs.
        if (!visible(item)) continue;
        yield document({ id: item.id, type, locale, content: item }, options);
      }
    }
  };
}
