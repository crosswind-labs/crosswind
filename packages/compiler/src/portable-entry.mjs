// The bundler supplies both virtual modules without executing the site's code.
import runtime from "crosswind:runtime";
import input from "crosswind:input";
import { compileCandidates } from "crosswind:compiler";
import { compileSelection } from "./selection.mjs";

// Keep css and buildMs at the top level for existing v1 runners.
export function compile(snapshot) {
  return compileSelection(input, runtime, snapshot, compileCandidates);
}
