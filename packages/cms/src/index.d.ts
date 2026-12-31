import type { Scope } from "@crosswindcss/cloud";

/** A document's renderer inputs. Body text, author information and credentials stay in the CMS. */
export interface InventoryDocument {
  id: string;
  type: string;
  locale?: string;
  blocks: string[];
  candidates: string[];
}
export type ContentSource = () => AsyncIterable<InventoryDocument> | Iterable<InventoryDocument>;
export interface SourceOptions {
  /** Number of documents requested at once, from 1 to 100. Defaults to 100. */
  pageSize?: number;
  /** Additional fields containing complete Tailwind class strings. */
  classFields?: string[];
  fetch?: typeof fetch;
}
export interface SnapshotOptions {
  site: string;
  siteId: string | number;
  sourceSequence: number;
  sources: ContentSource[];
}
export interface InventorySnapshot {
  version: 1;
  site: string;
  siteId: string | number;
  sourceSequence: number;
  contentRevision: string;
  publishing: true;
  documents: InventoryDocument[];
}
export function readSnapshot(options: SnapshotOptions): Promise<InventorySnapshot>;

export function syncContent(options: {
  database: string;
  apiUrl: string;
  scope: Scope;
  contentToken: string | (() => string | Promise<string>);
  siteId: string | number;
  sources: ContentSource[];
  /** Last sequence already accepted by Cloud when creating a new outbox. */
  initialSequence?: number;
  fetch?: typeof fetch;
}): Promise<{ status: "sent" | "unchanged"; sequence: number }>;
