import { createCrosswind } from "@crosswindcss/tanstack-start";
import { testFrontend } from "../../../scripts/fixtures/frontend.mjs";

testFrontend("TanStack Start", (options) => {
  const { loadHead, POST } = createCrosswind(options);
  return { read: async () => (await loadHead()).links[0], post: (request) => POST({ request }) };
});
