import type { ContentSource, SourceOptions } from "@crosswindcss/cms";
export { readSnapshot, syncContent } from "@crosswindcss/cms";

export function strapi(
  options: SourceOptions & {
    apiUrl: string;
    collections: string[];
    token?: string;
    locale?: string;
    populate?: string | Record<string, string>;
  },
): ContentSource;
