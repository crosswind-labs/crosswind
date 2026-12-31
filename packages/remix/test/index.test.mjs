import { createCrosswind } from "@crosswindcss/remix";
import { testFrontend } from "../../../scripts/fixtures/frontend.mjs";

testFrontend("Remix", (options) => {
  const { loader, action } = createCrosswind(options);
  return { read: async () => (await loader()).crosswind, post: (request) => action({ request }) };
});
