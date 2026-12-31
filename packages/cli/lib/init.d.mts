export interface InitPlan {
  root: string;
  config: string;
  dependencies: { name: string; version: string | null }[];
  /** Only additions are included. Existing CSS and project files stay private. */
  changes: { path: string; before: ""; after: string }[];
  applied: boolean;
}

export interface InitOptions {
  directory?: string;
  config?: string;
  framework?: string;
  cms?: string;
  css?: string;
  registry?: string;
  registryExport?: string;
  fixture?: string;
  dryRun?: boolean;
  apply?: boolean;
  json?: boolean;
  signal?: AbortSignal;
  review?: (plan: InitPlan) => boolean | Promise<boolean>;
}

export function init(options?: InitOptions): Promise<InitPlan>;
