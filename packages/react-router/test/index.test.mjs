import { createCrosswind } from "@crosswindcss/react-router";
import { testFrontend } from "../../../scripts/fixtures/frontend.mjs";

testFrontend("React Router", (options) => {
  const { loader, action } = createCrosswind(options);
  return { read: async () => (await loader()).crosswind, post: (request) => action({ request }) };
});
