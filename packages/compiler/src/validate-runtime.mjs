import { parse } from "acorn";
import { assertSeparator, configurationError } from "./configuration.mjs";

const name = (node) => node?.name ?? node?.value;
const field = (object, key) =>
  object?.properties?.find((property) => name(property.key) === key)?.value;

function checkConfig(object, declarations, seen = new Set()) {
  const config = declarations.get(object?.name) ?? object;
  if (config?.type !== "ObjectExpression" || seen.has(config)) return;
  seen.add(config);
  const separator = field(config, "separator");
  if (separator?.type === "Literal") assertSeparator(separator.value);
  for (const preset of field(config, "presets")?.elements ?? [])
    checkConfig(preset, declarations, seen);
  for (const property of config.properties)
    if (property.type === "SpreadElement") checkConfig(property.argument, declarations, seen);
}

// Inspect literal settings after esbuild resolves imported config files. Do not
// evaluate project code while preparing a release. At execution Tailwind also
// checks the effective separator after it has resolved presets and plugins.
export function validateRuntime(source, version) {
  if (!source.includes("separator") && version !== "4.3.5") return;
  const program = parse(source, { ecmaVersion: "latest", sourceType: "script" });
  const declarations = new Map();
  const nodes = [program];
  while (nodes.length) {
    const node = nodes.pop();
    if (
      node.type === "VariableDeclarator" &&
      node.id.type === "Identifier" &&
      node.init?.type === "ObjectExpression"
    )
      declarations.set(node.id.name, node.init);
    if (node.type === "AssignmentExpression") {
      const key = name(node.left.property);
      const value = declarations.get(node.right.name) ?? node.right;
      if (key === "separator" && value.type === "Literal") assertSeparator(value.value);
      // The imported module may itself export a Tailwind configuration.
      if (key === "exports") checkConfig(value, declarations);
      let config =
        key === "config" ? value : key === "exports" ? field(value, "config") : undefined;
      config = declarations.get(config?.name) ?? config;
      checkConfig(config, declarations);
      const runtimeExport =
        node.left.object?.name === "exports" || node.left.object?.name === "module";
      if (runtimeExport && version === "4.3.5" && config?.properties?.length)
        throw configurationError(
          "UNSUPPORTED_TAILWIND_CONFIG",
          "Remove the JavaScript configuration. Use @theme and @plugin in the input CSS for Tailwind 4.",
        );
    }
    for (const child of Object.values(node)) {
      if (child?.type) nodes.push(child);
      else if (Array.isArray(child)) {
        for (let i = child.length - 1; i >= 0; i--) if (child[i]?.type) nodes.push(child[i]);
      }
    }
  }
}
