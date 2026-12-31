// Verify both signatures and the exact field names of nested records,
// including optional fields that a simple assignment check would miss.
import * as parsers from "../src/index.mjs";
import * as declarations from "../src/index.js";

const publicSurface: typeof declarations = parsers;
const runtimeSurface: typeof parsers = declarations;

type Fields<T> = T extends object ? { [K in keyof T]: Fields<T[K]> } : T;
type Records<T> = {
  [K in keyof T as K extends `parse${string}` ? K : never]: T[K] extends (
    ...args: never[]
  ) => infer Output
    ? Fields<Output>
    : never;
};
type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2
    ? true
    : false;
type Expected = Records<typeof declarations>;
type Actual = Records<typeof parsers>;
type Differences = {
  [
    K in keyof Expected as Equal<Expected[K], Actual[K]> extends true
      ? never
      : K
  ]: never;
};
const recordsWithDivergentFields: Differences = {};
