import { Button } from "./primitives.js";

export function Hero() {
  return `<section class="grid items-center gap-8 lg:grid-cols-2 pt-10">
    <div>
      <p class="font-mono text-xs tracking-widest uppercase">Issue 01 · Vancouver Island</p>
      <h1 class="font-serif text-5xl xl:text-6xl tracking-tight my-5">Where the forest meets the sea</h1>
      <p class="mb-7">A walking guide to the coves and tide pools along the Juan de Fuca Trail.</p>
      <div class="flex gap-3 flex-wrap">` + Button() + Button(true) + `</div>
      <aside id="excerpt" popover class="m-auto max-w-xs rounded-xl p-6 bg-paper text-ink">
        <h2 class="font-serif text-2xl mb-3">At low tide</h2>
        <p>The trail ends at the beach. Look for the purple sea stars just below the last line of bladderwrack.</p>
        <button class="mt-4 underline" popovertarget="excerpt">Close</button>
      </aside>
    </div>
    <svg viewBox="0 0 300 348" role="img" aria-label="Sunset over the coast" class="w-full rounded-t-full">
      <path fill="#efb75c" d="M0 0h300v348H0z"/>
      <circle fill="#fff1ce" cx="178" cy="119" r="48"/>
      <path fill="#47796f" d="M0 186 68 165 85 167 117 154 167 154 203 144 248 147 300 119V348H0Z"/>
      <path fill="#81b8ad" d="M0 185h300v163H0z"/>
      <path fill="#fff1ce" d="m132 193 88-2-18 4h-62zm12 12 61-3v4zm21 10h35l-25 3zm-9 12 26-2-3 3z"/>
      <path fill="#173b36" d="m0 98 20 37 27 16 18 39 49 20-54 7 27 13-87 3zm300 103-58 33-55 6-30 14 93 4-15 14-47-2-79 29-44 6-65 23v24h300Z"/>
      <path d="M64 94q12-4 22 4 2-11 18-15m-6 26q8-3 14 2 3-8 12-10" stroke="currentColor" fill="none" stroke-width="2"/>
    </svg>
  </section>`;
}
