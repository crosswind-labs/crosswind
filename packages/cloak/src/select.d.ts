import type { CloakBlock, StyleBuilder } from "./content-candidates.js";
import type { VariantMapping } from "./variant-entries.js";

export interface CloakMappings {
  baseEntries?: string[];
  mappings?: Record<string, VariantMapping | { grouped: string }>;
}
export interface CloakRuntime<Document = unknown> {
  mappingFile?: string;
  styleBuilder?: StyleBuilder;
  selectors?: Record<string, (block: CloakBlock) => string>;
  selectEntries?(documents: Document[]): Iterable<string>;
}
export function selectCloakRelease<Document>(
  artifact: CloakMappings,
  runtime: CloakRuntime<Document>,
  snapshot: { documents: Document[] },
): { entries: string[]; candidates: string[] };
