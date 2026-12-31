const escape = (value) =>
  String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
function delta(names, sign) {
  if (!names.length) return "";
  const labels = names
    .slice(0, 4)
    .map((name) => `<code>${sign} ${escape(name)}</code>`)
    .join("");
  return `<div class="delta">${labels}${names.length > 4 ? `<small>and ${names.length - 4} more</small>` : ""}</div>`;
}
export function panel(state, page, history, error) {
  const { metrics, views, snapshot, selection, rules, diff, build } = state;
  const doc = snapshot.documents.find((item) => item.id === page);
  const block = doc.blocks[0] ?? "empty";
  const owners = snapshot.documents
    .filter((item) => item.blocks.includes("hero"))
    .map((item) => (item.id === "home" ? "Home" : "About"));
  const button = (value, text, selected, disabled = false) =>
    `<button type="submit" formaction="/${page}/${value}" ${selected ? 'aria-pressed="true"' : ""} ${disabled ? "disabled" : ""}>${text}</button>`;
  return `<!doctype html><html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Crosswind · ${page === "home" ? "Home" : "About"}</title>
<link href="/${metrics.hash}.css" rel="stylesheet"><link href="/panel.css" rel="stylesheet">
</head><body><main class="lab">
<header><div class="brand"><svg width="28" height="28" viewBox="0 0 28 28" fill="none" aria-hidden="true"><path d="M1 10h16a4 4 0 1 0-4-4M1 15h22a4 4 0 1 1-4 4M1 20h9a3 3 0 1 1-3 3" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"/></svg>Crosswind</div><span>Local example</span><a href="#controls">Edit</a><code>Build ${build}</code></header>
<div class="desk">
<div class="stage">${views[page]}
<p class="hint">${owners.length ? "Hero keeps Button’s hover rule on " + owners.join(" and ") + ". Try removing the last Hero." : "No page uses Hero. Add one to bring back Button’s hover rule."}</p></div>
<aside class="controls" id="controls">
<form method="post">
<h2>Edit ${page === "home" ? "Home" : "About"}</h2>
<p>Choose a block, then switch pages to see which styles they share.</p>
<div class="group">${["hero", "faq", "empty"].map((name, i) => button(name, ["Hero", "FAQ", "Empty"][i], block === name)).join("")}</div>
${button("spacing", (doc.candidates.length ? "Remove" : "Add") + " lg:py-24", doc.candidates.length)}
<div class="group">${button("undo", "Undo", false, !history)}${button("reset", "Reset")}</div>
${button("rename", "Try a missing mapping")}
${error ? `<div role="alert">${escape(error)} Showing the last successful page.</div>` : ""}
</form>
<section><h2>Site CSS</h2><dl>
<dt>Entries</dt><dd>${escape(selection.entries.join(", "))}${delta(diff.entries.added, "+")}${delta(diff.entries.removed, "−")}</dd>
<dt>Gzip</dt><dd>${metrics.gzipBytes.toLocaleString("en-US")} bytes${diff.gzip ? ` (${diff.gzip > 0 ? "+" : ""}${diff.gzip})` : ""}</dd>
<dt>Stylesheet</dt><dd><a href="/${metrics.hash}.css">${metrics.hash.slice(0, 10)} ↗</a></dd>
</dl>
<div class="proof">${["hover:bg-blue-700", "opacity-50", "backdrop:blur-3xl", "lg:py-24"]
    .map(
      (token) =>
        `<div><code>${token}</code><small>${rules.has(token) ? "included" : "absent"}</small></div>`,
    )
    .join("")}</div>
<p>${diff.added.length || diff.removed.length ? `${diff.added.length} added · ${diff.removed.length} removed` : history ? "Same rules after this edit." : "One catalog. Two pages."}</p>
${delta(diff.added, "+")}${delta(diff.removed, "−")}
</section></aside></div></main></body></html>`;
}
