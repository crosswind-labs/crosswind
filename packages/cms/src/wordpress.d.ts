import type { Inventory } from "@crosswindcss/protocol";

export function inventoryFromWordPress(
  value: unknown,
  options?: {
    /** Supply the durable sequence when a legacy catalog has none. */
    sourceSequence?: number;
    /** Parsed blocks for each referenced wp_block post at the same revision. */
    reusableBlocks?: Readonly<Record<string, readonly unknown[]>>;
  },
): Inventory;
