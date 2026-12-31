import { contentCandidates } from "./content-candidates.mjs";
import { variantEntries } from "./variant-entries.mjs";

function mappingError(code, document, file, message) {
  const id = document.id ?? document.ID;
  const location = id == null ? "" : ` in document ${String(id).slice(0, 120)}`;
  const detail = `${code}${location}. ${message.slice(0, 240)} Check ${file}.`.replace(/\s+/g, " ");
  return Object.assign(new Error(detail), { code });
}

/**
 * Cloak block selection. Build-time catalog candidate strings are added by the compiler.
 */
export function selectCloakRelease(artifact, runtime, snapshot) {
  const {
    styleBuilder,
    selectors = {},
    selectEntries,
    mappingFile = "artifact.mappings",
  } = runtime;
  const mappings = artifact.mappings ?? {};
  const selected = new Set([
    ...(artifact.baseEntries ?? []),
    ...(selectEntries?.(snapshot.documents) ?? []),
  ]);
  const visit = (value, document) => {
    if (!value || typeof value !== "object") return;
    if (typeof value.name === "string" && (value.attrs || value.data)) {
      const mapping = Object.hasOwn(mappings, value.name) && mappings[value.name];
      if (mapping?.grouped) selected.add(mapping.grouped);
      else if (mapping) {
        if (
          !Object.hasOwn(selectors, value.name) ||
          typeof selectors[value.name] !== "function"
        )
          throw mappingError(
            "CW_UNMAPPED_VARIANT",
            document,
            mappingFile,
            `No variant selector for ${value.name}.`,
          );
        const variant = selectors[value.name](value);
        const ids = variantEntries(mapping, variant);
        if (ids) for (const id of ids) selected.add(id);
        else if (value.name !== "core/group")
          throw mappingError(
            "CW_UNMAPPED_VARIANT",
            document,
            mappingFile,
            `No catalog entry for ${value.name}:${variant}.`,
          );
      } else if (value.name.startsWith("acf/"))
        throw mappingError(
          "CW_UNMAPPED_BLOCK",
          document,
          mappingFile,
          `No block mapping for ${value.name}.`,
        );
    }
    for (const child of Object.values(value)) visit(child, document);
  };
  for (const document of snapshot.documents) visit(document, document);
  return {
    entries: [...selected].sort(),
    candidates: contentCandidates(snapshot.documents, { styleBuilder }),
  };
}
