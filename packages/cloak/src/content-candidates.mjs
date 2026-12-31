/** Extract explicit class-bearing data, never ordinary prose or URLs. */
export function contentCandidates(documents, { styleBuilder } = {}) {
  const candidates = new Set();
  const add = (value) => {
    if (typeof value === "string")
      for (const token of value.split(/\s+/)) {
        if (token)
          candidates.add(token.startsWith(">") ? token.slice(1) : token);
      }
    else if (Array.isArray(value)) value.forEach(add);
    else if (value && typeof value === "object")
      for (const [key, child] of Object.entries(value)) {
        if (child === true) add(key);
        else add(child);
      }
  };
  function visit(value, parentBlock) {
    if (typeof value === "string") {
      // Rich text and HTML blocks can carry utilities too.
      for (const tag of value.matchAll(
        /<[A-Za-z][^<>"']*(?:(?:"[^"]*"|'[^']*')[^<>"']*)*>/g,
      )) {
        for (const match of tag[0].matchAll(
          /\sclass(?:Name)?\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g,
        ))
          add(match[1] ?? match[2] ?? match[3]);
      }
      return;
    }
    if (!value || typeof value !== "object") return;
    let block = parentBlock;
    if (typeof value.name === "string" && value.attrs) {
      block = { ...value, context: { ...value.context, parent: parentBlock } };
      if (styleBuilder) add(styleBuilder(block).classes);
    }
    for (const [key, child] of Object.entries(value)) {
      if (
        /(?:^|_)(?:class|classes|class_name|class_names)$|classNames?$/i.test(
          key,
        )
      )
        add(child);
      visit(child, block);
    }
  }
  visit(documents);
  return [...candidates].filter(Boolean).sort();
}
