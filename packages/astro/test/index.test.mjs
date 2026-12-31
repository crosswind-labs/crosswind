import { createCrosswind } from "@crosswindcss/astro";
import { testFrontend } from "../../../scripts/fixtures/frontend.mjs";

testFrontend("Astro", (options) => {
  const { stylesheet, POST } = createCrosswind(options);
  return { read: stylesheet, post: (request) => POST({ request }) };
});
