import {
  bearer,
  classKeys,
  document,
  endpoint,
  names,
  pageLimit,
  readPage,
  segment,
} from "@crosswindcss/cms/source";
export { readSnapshot, syncContent } from "@crosswindcss/cms";

export function sanity({ projectId, dataset, types, token, classFields, pageSize, fetch }) {
  if (!/^[a-z0-9]+$/.test(projectId ?? "")) throw new TypeError("Invalid Sanity project ID.");
  names(types, "Sanity document types");
  const base = `https://${projectId}.api.sanity.io`;
  const path = `v2025-02-19/data/query/${segment(dataset)}`;
  const options = { fields: classKeys(classFields), blockType: (node) => node._type };
  const limit = pageLimit(pageSize);
  return async function* () {
    let lastId = "";
    while (true) {
      const url = endpoint(base, path, {
        query: `*[_type in $types && _id > $lastId] | order(_id asc)[0...${limit}]`,
        $types: JSON.stringify(types),
        $lastId: JSON.stringify(lastId),
        perspective: "published",
      });
      const { data } = await readPage(url, { fetch, authorization: bearer(token) });
      if (!Array.isArray(data.result) || data.result.length > limit)
        throw new Error("Invalid Sanity query result.");
      for (const item of data.result) {
        if (
          typeof item?._id !== "string" ||
          item._id <= lastId ||
          /^(drafts|versions)\./.test(item._id) ||
          !types.includes(item._type)
        )
          throw new Error("Unexpected document in the published Sanity query.");
        yield document({ id: item._id, type: item._type, content: item }, options);
        lastId = item._id;
      }
      if (data.result.length < limit) return;
    }
  };
}
