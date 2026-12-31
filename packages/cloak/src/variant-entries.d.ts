export interface VariantMapping {
  variants: Record<string, string>;
  features?: Record<string, string>;
  groups?: string[];
}

export function variantEntries(mapping: VariantMapping, variant: string): string[] | null;
