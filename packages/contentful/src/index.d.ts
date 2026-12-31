import type { ContentSource, SourceOptions } from "@crosswindcss/cms";
export { readSnapshot, syncContent } from "@crosswindcss/cms";

export function contentful(
  options: SourceOptions & {
    space: string;
    environment?: string;
    accessToken: string;
    types: string[];
    locale?: string;
    include?: number;
    region?: "us" | "eu";
  },
): ContentSource;
