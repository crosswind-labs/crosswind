import type { Config as TailwindConfig } from "tailwindcss";
import type { CompilerInput, Selection, Snapshot } from "@crosswindcss/protocol";

export type {
  CompilerInput,
  CompilerArtifact,
  PreparedRelease,
  Selection,
} from "@crosswindcss/protocol";

export function unionCandidates(
  artifact: Pick<CompilerInput, "catalog">,
  selection: Selection,
): { selected: string[]; candidates: string[] };

export type CompilerOptions = {
  css: string;
  candidates: Iterable<string>;
} & (
  | { tailwindVersion?: "3.4.4"; config?: Partial<TailwindConfig> }
  | { tailwindVersion: "4.3.5"; config?: never }
);
export interface CompiledCSS {
  css: string;
  buildMs: number;
}
export function compileCandidates(options: CompilerOptions): Promise<CompiledCSS>;

export interface CompilerRuntime {
  config?: Partial<TailwindConfig>;
  select(snapshot: Snapshot): Selection | Promise<Selection>;
}
export type CompilationMetadata = {
  selectedEntries: string[];
  catalogEntries: number;
  candidateCount: number;
  buildMs: number;
  baselineBytes?: number;
  baselineGzipBytes?: number;
};
export function compileRuntime(
  input: Pick<
    CompilerInput,
    "catalog" | "compiler" | "css" | "baselineBytes" | "baselineGzipBytes"
  >,
  runtime: CompilerRuntime,
  snapshot: Snapshot,
): Promise<CompiledCSS & { metadata: CompilationMetadata }>;
