import { harnessIdentity, type HarnessShape } from "@/lib/harness-identity";
import { cn } from "@/lib/utils";

function ShapeIcon({ shape, color, glyph }: { shape: HarnessShape; color: string; glyph: string }) {
  const common = { fill: color, stroke: "rgba(0,0,0,0.25)", strokeWidth: 1 };
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className="size-full">
      {shape === "hex" ? (
        <polygon points="12,2 21,7 21,17 12,22 3,17 3,7" {...common} />
      ) : shape === "diamond" ? (
        <polygon points="12,2 22,12 12,22 2,12" {...common} />
      ) : shape === "triangle" ? (
        <polygon points="12,2 22,21 2,21" {...common} />
      ) : shape === "circle" ? (
        <circle cx="12" cy="12" r="9.5" {...common} />
      ) : shape === "pill" ? (
        <rect x="3" y="5" width="18" height="14" rx="7" {...common} />
      ) : (
        <rect x="3" y="3" width="18" height="18" rx="2" {...common} />
      )}
      <text
        x="12"
        y="15.5"
        textAnchor="middle"
        fontSize="9"
        fontWeight="700"
        fill="#0b0d12"
        fontFamily="ui-monospace, monospace"
      >
        {glyph}
      </text>
    </svg>
  );
}

export function HarnessBadge({
  harness,
  showLabel = true,
  size = "sm",
  className,
}: {
  harness: string;
  showLabel?: boolean;
  size?: "sm" | "md";
  className?: string;
}) {
  const identity = harnessIdentity(harness);
  const box = size === "md" ? "size-7" : "size-5";
  return (
    <span className={cn("inline-flex min-w-0 items-center gap-1.5", className)}>
      <span
        className={cn("inline-flex shrink-0 items-center justify-center", box)}
        title={`${identity.label} (${identity.shape})`}
      >
        <ShapeIcon shape={identity.shape} color={identity.color} glyph={identity.glyph} />
      </span>
      {showLabel ? (
        <span className="truncate text-xs" style={{ color: identity.color }}>
          {identity.label}
        </span>
      ) : null}
    </span>
  );
}
