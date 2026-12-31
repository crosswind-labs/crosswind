"use client";
import { useEffect } from "react";
import { parseLocalManifest } from "@crosswindcss/protocol";
function LiveStyles({ initial }) {
  useEffect(() => {
    let stopped = false;
    let hash = initial.hash;
    let pending = false;
    let replacement;
    let loadTimer;
    const controller = new AbortController();
    let active = [...document.querySelectorAll('link[rel="stylesheet"]')].find(
      (link) => link.href === initial.cssUrl,
    );
    if (active) active.dataset.crosswind = hash;
    document.documentElement.dataset.crosswind = hash;
    const timer = setInterval(async () => {
      if (pending || document.hidden) return;
      pending = true;
      try {
        const response = await fetch("/api/crosswind", {
          cache: "no-store",
          signal: AbortSignal.any([
            controller.signal,
            AbortSignal.timeout(1e4),
          ]),
        });
        if (!response.ok) return;
        const next = parseLocalManifest(await response.json(), {
          site: initial.site,
          release: initial.release,
        });
        if (stopped || next.hash === hash) return;
        const link = document.createElement("link");
        replacement = link;
        link.rel = "stylesheet";
        link.href = next.cssUrl;
        link.dataset.crosswind = next.hash;
        link.onload = () => {
          if (stopped) return;
          clearTimeout(loadTimer);
          active?.remove();
          active = link;
          replacement = void 0;
          hash = next.hash;
          pending = false;
          document.documentElement.dataset.crosswind = hash;
        };
        link.onerror = () => {
          clearTimeout(loadTimer);
          link.remove();
          replacement = void 0;
          pending = false;
        };
        loadTimer = setTimeout(() => {
          link.remove();
          replacement = void 0;
          pending = false;
        }, 1e4);
        document.head.append(link);
      } catch {
      } finally {
        if (!replacement) pending = false;
      }
    }, 1500);
    return () => {
      stopped = true;
      controller.abort();
      clearInterval(timer);
      clearTimeout(loadTimer);
      if (replacement) {
        replacement.onload = null;
        replacement.onerror = null;
        replacement.remove();
      }
    };
  }, [initial.hash, initial.cssUrl, initial.site, initial.release]);
  return null;
}
export { LiveStyles };
