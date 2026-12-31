export interface SelectorOptions {
  entries: Record<string, string | readonly string[]>;
  baseEntries?: readonly string[];
  /** Defaults to strict. Use report to migrate or legacy to retain the 0.1 result. */
  coverage?: "strict" | "report" | "legacy";
  /** Types whose styling the application supplies separately. */
  ignore?: readonly string[];
  /** Name to show in mapping errors. Defaults to crosswind-runtime.cjs. */
  mappingFile?: string;
}

export interface BlockReference {
  documentId: string | number | null;
  documentType: string;
  locale?: string;
  block: string;
}

export interface SelectionCoverage {
  mapped: (BlockReference & { entries: string[] })[];
  ignored: BlockReference[];
  unknown: BlockReference[];
}

export class UnmappedBlockError extends Error {
  readonly code: "CW_UNMAPPED_BLOCK";
  readonly coverage: SelectionCoverage;
  constructor(coverage: SelectionCoverage, mappingFile: string);
}

interface Snapshot {
  documents: readonly {
    id?: string | number;
    type: string;
    locale?: string;
    blocks: readonly string[];
    candidates: readonly string[];
  }[];
}

interface Selection {
  entries: string[];
  candidates: string[];
  coverage?: SelectionCoverage;
}

export function createSelector(
  options: SelectorOptions & { coverage?: "strict" | "report" },
): (snapshot: Snapshot) => Selection & { coverage: SelectionCoverage };
export function createSelector(options: SelectorOptions): (snapshot: Snapshot) => Selection;
