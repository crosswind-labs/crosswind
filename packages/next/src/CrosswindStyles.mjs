import { Fragment, jsx, jsxs } from "react/jsx-runtime";
import { preconnect } from "react-dom";
import { LiveStyles } from "./LiveStyles.mjs";
async function CrosswindStyles({ manifest, live = false }) {
  if (/^https?:\/\//i.test(manifest.cssUrl)) {
    preconnect(new URL(manifest.cssUrl).origin);
  }
  return /* @__PURE__ */ jsxs(Fragment, {
    children: [
      /* @__PURE__ */ jsx("link", {
        rel: "stylesheet",
        href: manifest.cssUrl,
        precedence: "crosswind",
      }),
      live &&
        "mode" in manifest &&
        process.env.NODE_ENV === "development" &&
        process.env.CROSSWIND_LIVE !== "0" &&
        /* @__PURE__ */ jsx(LiveStyles, { initial: manifest }),
    ],
  });
}
export { CrosswindStyles };
