import type { Inventory, Selection } from "@crosswindcss/protocol";

export interface TailpackEntry {
  path: string;
  exports?: string[];
  candidates?: string[];
  sources?: string[];
}
export interface TailpackResolve {
  aliases?: Record<string, string>;
  tsconfig?: string | null;
  external?: string[];
  external_exports?: Record<string, string[]>;
  conditions?: string[];
  extensions?: string[];
  overrides?: {
    from: string;
    to: string;
    imported_from?: string | null;
    exclude_importers?: string[];
  }[];
}
export type LocalSelection = Selection;
type Reader = (options: { signal: AbortSignal }) => Inventory | Promise<Inventory>;
type Selector = (snapshot: Inventory) => LocalSelection | Promise<LocalSelection>;
export interface Project {
  css: string;
  /** Reference sources for comparison, relative to the project. Defaults to src. */
  sources?: string[];
  required?: string[];
  preview?: { command: string[] };
  content: {
    ignore?: string[];
    intervalMs?: number;
  } & ({ fixture: string; read?: Reader } | { fixture?: string; read: Reader });
  select?: Selector;
}
type Derived = {
  always?: Record<string, TailpackEntry>;
  resolve?: TailpackResolve;
  catalog?: never;
  baseEntries?: never;
} & (
  | { registry: { path: string; export?: string }; entries?: never }
  | { registry?: never; entries: Record<string, TailpackEntry> }
);
type Catalog = {
  catalog: string;
  baseEntries?: string[];
  always?: never;
  resolve?: never;
  registry?: never;
} & (
  | { entries: Record<string, string | string[]> }
  | { entries?: Record<string, string | string[]>; select: Selector }
);

export type CrosswindConfig = Project & (Derived | Catalog);
export function defineConfig(config: CrosswindConfig): CrosswindConfig;
export function loadConfig(options?: { directory?: string; config?: string }): Promise<{
  config: CrosswindConfig;
  root: string;
  file: string;
}>;
export function projectFile(root: string, value: string, label?: string): Promise<string>;
