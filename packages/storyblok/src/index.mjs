import {
  classKeys,
  countedPages,
  document,
  endpoint,
  pageLimit,
  readPage,
} from "@crosswindcss/cms/source";
export { readSnapshot, syncContent } from "@crosswindcss/cms";

const origins = new Map([
  ["eu", "https://api.storyblok.com"],
  ["us", "https://api-us.storyblok.com"],
  ["ca", "https://api-ca.storyblok.com"],
  ["ap", "https://api-ap.storyblok.com"],
  ["cn", "https://app.storyblokchina.cn"],
]);

export function storyblok({
  accessToken,
  region = "eu",
  startsWith,
  language,
  classFields,
  pageSize,
  fetch,
}) {
  if (!accessToken || !origins.has(region)) throw new TypeError("Invalid Storyblok delivery settings.");
  const options = { fields: classKeys(classFields), blockType: (node) => node.component };
  const limit = pageLimit(pageSize);
  return async function* () {
    let cv;
    yield* countedPages(async (page) => {
      const url = endpoint(origins.get(region), "v2/cdn/stories", {
        token: accessToken,
        version: "published",
        starts_with: startsWith,
        language,
        sort_by: "id:asc",
        per_page: limit,
        page,
        cv,
      });
      const { data, headers } = await readPage(url, { fetch });
      const total = headers.get("total");
      if (
        !Array.isArray(data.stories) ||
        !/^\d+$/.test(total ?? "") ||
        !Number.isSafeInteger(data.cv) ||
        (cv !== undefined && cv !== data.cv)
      )
        throw new Error("Invalid or changing Storyblok stories page.");
      cv = data.cv;
      const items = data.stories.map((story) =>
        document(
          { id: story.uuid, type: story.content?.component, locale: language, content: story.content },
          options,
        ),
      );
      return { items, total: Number(total) };
    });
  };
}
