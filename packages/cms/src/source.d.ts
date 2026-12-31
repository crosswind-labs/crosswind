import type { InventoryDocument } from "./index.js";

export function pageLimit(size?: number): number;
export function names(values: string[], label: string): string[];
export function segment(value: string): string;
export function endpoint(
  base: string,
  path: string,
  params: Record<string, string | number | boolean | undefined>,
): URL;
export function readPage<T = unknown>(
  url: URL,
  options?: { fetch?: typeof fetch; authorization?: string },
): Promise<{ data: T; headers: Headers }>;
export function countedPages<T>(
  read: (page: number, offset: number) => Promise<{ items: T[]; total: number }>,
): AsyncGenerator<T>;
export function bearer(token?: string): string | undefined;
export function classKeys(extra?: string[]): Set<string>;
export function document(
  input: { id: string | number; type: string; locale?: string; content: object },
  options: {
    fields: ReadonlySet<string>;
    blockType(node: Record<string, unknown>): unknown;
    linkedEntry?(node: Record<string, unknown>): unknown;
    visible?(node: Record<string, unknown>): boolean;
  },
): InventoryDocument;
