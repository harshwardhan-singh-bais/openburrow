"use client";
import { useEffect, useRef } from "react";

// Pinned run: the session on the right shows the step whose text is in view.
// Without scripting the first step's session shows and every step's text reads in order.
export function Pinned({ steps, visuals }: { steps: React.ReactNode; visuals: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const root = ref.current;
    if (!root) return;
    const items = Array.from(root.querySelectorAll<HTMLElement>(".steps > li"));
    const views = Array.from(root.querySelectorAll<HTMLElement>("[data-step]"));
    const io = new IntersectionObserver((entries) => {
      for (const e of entries) {
        if (!e.isIntersecting) continue;
        const n = items.indexOf(e.target as HTMLElement);
        views.forEach((v, i) => v.toggleAttribute("data-on", i === n));
      }
    }, { rootMargin: "-45% 0px -45% 0px" });
    items.forEach((i) => io.observe(i));
    return () => io.disconnect();
  }, []);
  return (
    <div className="pinned" ref={ref}>
      <div>{steps}</div>
      <div className="pinned__visual">{visuals}</div>
    </div>
  );
}
