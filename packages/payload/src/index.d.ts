import type { ContentSource, SourceOptions } from "@crosswindcss/cms";
export { readSnapshot, syncContent } from "@crosswindcss/cms";

export function payload(
  options: SourceOptions & {
    apiUrl: string;
    collections: string[];
    authorization?: string;
    locale?: string;
    depth?: number;
  },
): ContentSource;
