export interface CloakBlock {
  name: string;
  attrs?: Record<string, unknown>;
  data?: Record<string, unknown>;
  context?: Record<string, unknown> & { parent?: CloakBlock };
  [key: string]: unknown;
}
export type StyleBuilder = (block: CloakBlock) => { classes?: unknown };

export function contentCandidates(
  documents: unknown[],
  options?: { styleBuilder?: StyleBuilder },
): string[];
