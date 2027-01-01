import type { LocalManifest } from "@crosswindcss/protocol";

// SQLite returns numbers for BIGINT, postgres.js returns decimal strings.
type Timestamp = number | string;

export interface Agency {
  id: string;
  name: string;
  created_at: Timestamp;
}
export interface StorageConfiguration {
  driver: string;
  [option: string]: unknown;
}
export interface Environment {
  id: string;
  agency_id: string;
  project: string;
  name: string;
  content_url: string;
  site_id: string;
  frontend_url: string;
  generation: number;
  enabled: 0 | 1;
  created_at: Timestamp;
}
export interface EnvironmentWithCredentials extends Environment {
  credentials: {
    token: string;
    storage: StorageConfiguration;
    contentHeaders?: Record<string, string>;
    wordpressInventory?: boolean;
  };
}
export interface Release {
  id: string;
  agency_id: string;
  environment_id: string;
  release: string;
  artifact_hash: string;
  artifact_key: string;
  /** JSON-encoded array of registered webhook URLs. */
  frontend_urls: string;
  active: 0 | 1;
  created_at: Timestamp;
}
export interface RegisteredRelease extends Release {
  created: boolean;
  reactivated: boolean;
}
export interface Job {
  id: string;
  agency_id: string;
  environment_id: string;
  release_id: string;
  generation: number;
  status: "queued" | "running" | "succeeded" | "failed" | "superseded";
  attempts: number;
  lease_owner: string | null;
  lease_until: Timestamp;
  available_at: Timestamp;
  created_at: Timestamp;
  updated_at: Timestamp;
  error: string | null;
  manifest: LocalManifest | null;
  notifications: string[];
}
export interface JobSummary extends Job {
  is_current: 0 | 1;
  frontend_urls: string;
  current_phase: string | null;
  current_detail: string | null;
  phase_started_at: Timestamp | null;
  project: string;
  environment_name: string;
  release: string;
}
export interface JobEvent {
  phase: string;
  detail: string;
  created_at: Timestamp;
}
export interface ClaimedJob {
  state: "claimed";
  owner: string;
  job: Job;
  environment: EnvironmentWithCredentials;
  release: Release;
}
export type ClaimResult = ClaimedJob | { state: "busy" | "done" };
export type RunResult =
  | { state: "waiting" | "succeeded"; manifest: LocalManifest }
  | { state: "failed"; manifest?: LocalManifest }
  | { state: "done" | "superseded" | "queued"; manifest?: never };
