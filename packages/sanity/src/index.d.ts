import type { ContentSource, SourceOptions } from "@crosswindcss/cms";
export { readSnapshot, syncContent } from "@crosswindcss/cms";

export function sanity(
  options: SourceOptions & {
    projectId: string;
    dataset: string;
    types: string[];
    token?: string;
  },
): ContentSource;
