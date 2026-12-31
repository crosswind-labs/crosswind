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

export function strapi({
  apiUrl,
  collections,
  token,
  locale,
  populate = "*",
  classFields,
  pageSize,
  fetch,
}) {
  names(collections, "Strapi collection API IDs").forEach(segment);
  // Accept the same bracketed populate parameters as Strapi's REST query builder.
  const population = typeof populate === "string" ? { populate } : populate;
  if (
    !population ||
    Object.keys(population).some((key) => key !== "populate" && !/^populate(?:\[[^\]]+\])+$/.test(key))
  )
    throw new TypeError("Expected Strapi populate parameters.");
  const options = { fields: classKeys(classFields), blockType: (node) => node.__component };
  const limit = pageLimit(pageSize);
  return async function* () {
    for (const type of collections) {
      yield* countedPages(async (page) => {
        const url = endpoint(apiUrl, type, {
          ...population,
          status: "published",
          locale,
          sort: "documentId:asc",
          "pagination[page]": page,
          "pagination[pageSize]": limit,
          "pagination[withCount]": true,
        });
        const { data } = await readPage(url, { fetch, authorization: bearer(token) });
        const pagination = data.meta?.pagination;
        if (!Array.isArray(data.data) || pagination?.page !== page)
          throw new Error("Invalid Strapi collection page.");
        const items = data.data.map((item) => {
          if (item.publishedAt === null) throw new Error("Unexpected unpublished Strapi document.");
          return document(
            { id: item.documentId, type, locale: item.locale ?? locale, content: item },
            options,
          );
        });
        return { items, total: pagination.total };
      });
    }
  };
}
