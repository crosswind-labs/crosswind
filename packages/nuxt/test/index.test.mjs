import { createApp, toWebHandler } from "h3";
import { createCrosswind } from "@crosswindcss/nuxt";
import { testFrontend } from "../../../scripts/fixtures/frontend.mjs";

testFrontend("Nuxt", (options) => {
  const { head, notification } = createCrosswind(options);
  const app = toWebHandler(createApp().use("/head", head).use("/hook", notification));
  return {
    read: async () => (await (await app(new Request("https://site.example/head"))).json()).link[0],
    post: app,
  };
});
