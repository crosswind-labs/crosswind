/** @type {import("@crosswindcss/cli/config").CrosswindConfig} */
export default {
  css: "src/app.css",
  always: { shell: { path: "src/shell.js", exports: ["Shell"] } },
  registry: { path: "src/blocks.js", export: "blocks" },
  content: { fixture: "content.json" },
};
