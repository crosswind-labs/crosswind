import type { CrosswindConfig, TailpackEntry, TailpackResolve } from "./config.mjs";

export interface EntryMapping {
  tailpack: {
    root: string;
    version?: 1;
    entries: Record<string, TailpackEntry>;
    candidates?: string[];
    resolve?: TailpackResolve;
  };
  entries: Record<string, string | string[]>;
  baseEntries: string[];
  mappingFile: string;
}

export function resolveEntries(config: CrosswindConfig, root: string): Promise<EntryMapping>;
