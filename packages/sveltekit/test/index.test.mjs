import { createCrosswind } from "@crosswindcss/sveltekit";
import { testFrontend } from "../../../scripts/fixtures/frontend.mjs";

testFrontend("SvelteKit", (options) => {
  const { load, POST } = createCrosswind(options);
  return { read: async () => (await load()).crosswind, post: (request) => POST({ request }) };
});
