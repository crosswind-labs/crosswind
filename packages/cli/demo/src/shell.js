export function Shell(page, body) {
  return `<article id="site" class="bg-paper text-ink min-h-96 rounded-xl p-6 sm:p-10">
    <nav class="flex items-center justify-between gap-4 border-b border-ink/25 pb-5">
      <strong class="font-serif text-2xl tracking-tight">Fieldnotes</strong>
      <div class="flex gap-4 text-sm">` + ["home", "about"].map(id =>
        '<a class="capitalize hover:underline aria-[current=page]:underline" href="/' + id + '" ' +
        (page === id ? 'aria-current="page"' : "") + ">" + id + "</a>"
      ).join("") + `</div>
    </nav>
    ` + body + "</article>";
}
