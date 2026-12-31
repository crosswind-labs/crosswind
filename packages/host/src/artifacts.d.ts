import type { S3Client } from "@aws-sdk/client-s3";
import type { CompilerArtifact, CompilerInput, PreparedRelease } from "@crosswindcss/protocol";

export type {
  CompilerArtifact,
  CompilerInput,
  CompilerPackage,
  PreparedRelease,
} from "@crosswindcss/protocol";

export interface StoredArtifact {
  hash: string;
  key: string;
}
export interface ArtifactStore {
  put(value: CompilerArtifact): Promise<StoredArtifact>;
  get(key: string, hash: string): Promise<CompilerArtifact>;
}
export class LocalArtifactStore implements ArtifactStore {
  constructor(root: string);
  root: string;
  put(value: CompilerArtifact): Promise<StoredArtifact>;
  get(key: string, hash: string): Promise<CompilerArtifact>;
}
export class S3ArtifactStore implements ArtifactStore {
  constructor(options: { client: Pick<S3Client, "send">; bucket: string; prefix?: string });
  put(value: CompilerArtifact): Promise<StoredArtifact>;
  get(key: string, hash: string): Promise<CompilerArtifact>;
}
export function digest(bytes: Uint8Array | string): string;
export function compilerRelease(value: Partial<CompilerInput> | Partial<PreparedRelease>): string;
export function validatePackage(value: unknown): CompilerArtifact;
