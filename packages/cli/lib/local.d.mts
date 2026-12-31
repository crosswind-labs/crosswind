import type { Diagnostic, SelectionCoverage } from "@crosswindcss/protocol";

export { resolveEntries, type EntryMapping } from "./registry.mjs";
export { init, type InitOptions, type InitPlan } from "./init.mjs";
export { defineConfig, type CrosswindConfig } from "./config.mjs";

export interface ProjectOptions {
  directory?: string;
  config?: string;
  fixture?: string;
  signal?: AbortSignal;
}
export interface Measurement {
  bytes: number;
  gzipBytes: number;
  hash: string;
}
export interface Report {
  ok: true;
  source: string;
  site: string;
  sourceSequence: number;
  contentRevision: string;
  fingerprint?: string;
  entries: string[];
  entryChanges: { added: string[]; removed: string[] };
  explicitCandidates: number;
  documents: number;
  coverage: SelectionCoverage;
  diagnostics: Diagnostic[];
  compiler: string;
  builds: { selected: Measurement; allEntries?: Measurement; fullSource?: Measurement };
  excluded: string[];
  removed?: string[];
  retainedSources: string[];
  referenceSources?: string[];
  unmatchedContent: string[];
}

export function check(options?: ProjectOptions & { compare?: boolean }): Promise<Report>;
export function build(
  options?: ProjectOptions & { compare?: boolean; output?: string },
): Promise<Report & { output: string }>;

export interface Page {
  id: string;
  type: string;
  locale?: string;
}
export interface PageStyles extends Page {
  blocks: { block: string; entries: string[]; variants?: string[] }[];
  candidates: string[];
  entries: string[];
  emitted: string[];
}
export interface ClassExplanation {
  ok: boolean;
  candidate: string;
  entries: string[];
  explicit: boolean;
  shared: string[];
  pages: (Page & { blocks: string[]; explicit: boolean })[];
  selectors: string[];
  origins: Record<
    string,
    {
      diagnostics: Diagnostic[];
      external: string[];
      origins: {
        kind: string;
        binding?: string;
        chain: { via: string; file: string; export?: string }[];
        span?: { start: number; end: number; line: number; column: number };
      }[];
    }
  >;
}
export function explain(
  options: ProjectOptions & { candidate: string; page?: never },
): Promise<ClassExplanation>;
export function explain(
  options: ProjectOptions & { page: string; candidate?: never },
): Promise<{ ok: true; pages: PageStyles[] }>;
export interface FeedEvent {
  ok: boolean;
  source: string;
  changed: boolean;
  count: number;
  sourceSequence: number;
  refreshedAt: string;
  stale?: boolean;
  reason?: string;
}
export function develop(
  options?: ProjectOptions & {
    command?: string[];
    drafts?: boolean;
    once?: boolean;
    /** Route child output to stderr when stdout carries structured events. */
    json?: boolean;
    onRefresh?: (event: FeedEvent) => void;
  },
): Promise<FeedEvent & { exitCode: number }>;
