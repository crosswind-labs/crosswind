import { createPageHandlers } from "@crosswindcss/cloud/frontend";

/** Call loadHead from a Start server function. POST is a native server route handler. */
export function createCrosswind(options) {
  const { load, handle } = createPageHandlers(options);
  return {
    loadHead: async () => ({ links: [(await load()).crosswind] }),
    POST: handle,
  };
}
