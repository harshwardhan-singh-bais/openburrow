"use client";
import { useEffect, useRef } from "react";

export type Line = { who: string; kind: "you" | "agent" | "added" | "room"; text: React.ReactNode };

// The room, set in type. Lines arrive one by one when the panel scrolls into view;
// without scripting (or with reduced motion) every line is simply there.
export function Session({ title, meta, lines, play = true }: { title: string; meta: string; lines: Line[]; play?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || !play) return;
    const items = Array.from(el.querySelectorAll<HTMLElement>(".msg"));
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const show = () => items.forEach((m, i) => setTimeout(() => m.classList.add("is-in"), reduce ? 0 : 350 + i * 650));
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) { show(); io.disconnect(); }
    }, { threshold: 0.3 });
    io.observe(el);
    return () => io.disconnect();
  }, [play]);

  return (
    <div className="session" ref={ref} data-play={play ? "" : undefined}>
      <div className="session__bar"><span>{title}</span><span>{meta}</span></div>
      <ol className="session__log">
        {lines.map((l, i) => (
          <li key={i} className="msg" data-kind={l.kind === "added" ? "added" : undefined}>
            <span className="msg__who" data-kind={l.kind === "added" ? "agent" : l.kind}>{l.who}</span>
            <span className="msg__body">{l.text}</span>
          </li>
        ))}
      </ol>
      <div className="session__say" aria-hidden="true">&gt; <span className="caret">&nbsp;</span></div>
    </div>
  );
}
