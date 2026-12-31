export function Shell({ page, children, revision, pageRevision, retained, build }) {
  return (
    <main
      data-build={build}
      data-revision={revision}
      data-crosswind-revision={revision}
      data-crosswind-page-revision={pageRevision}
      data-retained={String(retained)}
      className="min-h-screen bg-paper text-ink"
    >
      <div className="mx-auto max-w-6xl px-6 pb-12 md:px-12">
        <header className="flex flex-wrap items-center justify-between gap-4 border-b border-ink pb-5 pt-8">
          <a href="/coast" className="flex items-center gap-3 font-serif text-3xl tracking-tight">
            <svg viewBox="0 0 40 40" className="h-9 w-9 fill-pine" aria-hidden="true">
              <path d="M19 0h2v40h-2zM0 19h40v2H0zM6 5l29 29-1 1L5 6zM5 34 34 5l1 1L6 35z" />
              <circle cx="20" cy="20" r="9" />
            </svg>
            Field Notes
          </a>
          <nav aria-label="Field notes" className="flex gap-6 text-sm">
            {["coast", "grove", "ridge"].map((slug) => (
              <a
                key={slug}
                href={"/" + slug}
                aria-current={slug === page.slug ? "page" : undefined}
                className="capitalize underline-offset-8 hover:underline aria-[current=page]:underline"
              >
                {slug}
              </a>
            ))}
          </nav>
        </header>
        <article>
          <div className="py-12 md:py-16">
            <p className="mb-4 font-mono text-xs uppercase tracking-widest text-pine">
              Pacific coast &nbsp; / &nbsp; Notebook 01
            </p>
            <h1 className="text-balance font-serif text-5xl leading-none tracking-tight md:text-8xl">
              {page.title}
            </h1>
          </div>
          <div className="space-y-10">{children}</div>
        </article>
        <footer className="mt-14 flex flex-wrap justify-between gap-4 border-t border-line pt-5 font-mono text-xs text-pine">
          <span>Crosswind · WordPress + Next.js</span>
          <span>
            {retained ? "Last matching page" : "Current page"} · {revision}
          </span>
        </footer>
      </div>
    </main>
  );
}
