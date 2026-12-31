import type { FrontendOptions, RouteHandler, Stylesheet } from "@crosswindcss/cloud/frontend";
export type { FrontendOptions } from "@crosswindcss/cloud/frontend";
export function createCrosswind(options: FrontendOptions): {
  stylesheet: () => Promise<Stylesheet>;
  POST: RouteHandler;
};
