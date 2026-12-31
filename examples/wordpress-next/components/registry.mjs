// @ts-check
import { Aside, Hero, Note } from "./Blocks.jsx";

// Next imports these components. The build reads this declaration without
// executing the application and derives the Tailpack entries and selector.
/** @satisfies {Record<string, (props: {text: string, spacing: string}) => unknown>} */
export const blocks = {
  "field/hero": Hero,
  "field/note": Note,
  "field/aside": Aside,
};
