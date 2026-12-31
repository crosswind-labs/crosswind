import type { FrontendOptions, RouteHandler, Stylesheet } from "@crosswindcss/cloud/frontend";
export type { FrontendOptions } from "@crosswindcss/cloud/frontend";
export function createCrosswind(options: FrontendOptions): {
  load: () => Promise<{ crosswind: Stylesheet }>;
  POST: RouteHandler;
};
