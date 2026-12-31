import { createPageHandlers } from "@crosswindcss/cloud/frontend";

export function createCrosswind(options) {
  const { load, handle } = createPageHandlers(options);
  return { loader: load, action: handle };
}
