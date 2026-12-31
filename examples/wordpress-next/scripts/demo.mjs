import { lab } from "./lab.mjs";
import { setInterval } from "node:timers";

await lab(async (site) => {
  const deployment = await site.publish("demo", site.live);
  console.log(`
Open ${site.live}/coast
Edit pages at ${site.env.CROSSWIND_CMS_URL}/wp-admin/
Sign in as editor. The one-time site password is in ${site.dir}/editor-password
Insert a Hero, choose Open spacing, save, then reload the page.
The frontend build will stay at ${deployment.id}.
Press Ctrl+C to remove this temporary site and database.`);
  const retry = setInterval(
    () => site.wp("retry").catch((error) => console.warn(error.message)),
    60_000,
  );
  try {
    if (!site.signal.aborted)
      await new Promise((resolve) =>
        site.signal.addEventListener("abort", resolve, { once: true }),
      );
  } finally {
    clearInterval(retry);
  }
});
