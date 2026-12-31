export function Hero({ text, spacing }) {
  return (
    <section
      data-hero=""
      className={[
        "grid items-center gap-9 rounded-3xl bg-pine px-7 py-10 text-paper lg:grid-cols-2 lg:px-14",
        spacing,
      ].join(" ")}
    >
      <div>
        <p className="mb-5 font-mono text-xs uppercase tracking-widest text-mist">On the trail</p>
        <h2 className="font-serif text-4xl leading-tight md:text-6xl">{text}</h2>
        <div className="mt-9 flex flex-wrap items-center gap-4 text-sm">
          <a
            data-action=""
            href="/grove"
            className="rounded-full bg-sun px-5 py-3 font-semibold text-ink hover:bg-paper focus-visible:ring-2"
          >
            Visit the grove ↗
          </a>
          <button
            disabled
            className="rounded-full border border-mist px-5 py-3 disabled:cursor-not-allowed disabled:opacity-40"
          >
            Map offline
          </button>
        </div>
      </div>
      <svg aria-hidden="true" viewBox="0 0 400 300" className="w-full rounded-t-full bg-mist">
        <circle cx="236" cy="110" r="54" className="fill-sun" />
        <path d="M0 150 80 80 190 156 280 125 400 205V300H0Z" className="fill-sea" />
        <path d="M0 184 Q78 114 150 173 T400 191V300H0Z" className="fill-ink" />
        <path d="M0 210Q125 178 208 219 T400 203V300H0Z" className="fill-sea" />
        <g className="stroke-mist" fill="none" strokeWidth="2">
          {[0, 1, 2, 3, 4].map((i) => (
            <path
              key={i}
              transform={"translate(0 " + i * 13 + ")"}
              d="M0 223Q125 191 208 232 T400 216"
            />
          ))}
        </g>
      </svg>
    </section>
  );
}

export function Note({ text }) {
  return (
    <section className="grid gap-4 border-t border-line py-9 md:grid-cols-3">
      <h2 className="font-mono text-xs uppercase tracking-widest text-pine">From the journal</h2>
      <p className="max-w-2xl font-serif text-2xl leading-relaxed md:col-span-2 md:text-3xl">
        {text}
      </p>
    </section>
  );
}

export function Aside({ text }) {
  return <aside className="border-l-4 border-sun pl-6 font-serif text-xl italic">{text}</aside>;
}
