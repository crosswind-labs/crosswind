import type { ContentSource, SourceOptions } from "@crosswindcss/cms";
export { readSnapshot, syncContent } from "@crosswindcss/cms";

export function storyblok(
  options: SourceOptions & {
    accessToken: string;
    region?: "eu" | "us" | "ca" | "ap" | "cn";
    startsWith?: string;
    language?: string;
  },
): ContentSource;
