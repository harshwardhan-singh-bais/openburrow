/**
 * The OpenBurrow mark: a single isometric block, green top over earth, with a
 * burrow mouth on its face. Inline SVG so it needs no asset request and stays
 * sharp at any size.
 */
export function BurrowMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" aria-hidden="true" className={className}>
      <path d="M16 3 28.5 10 16 17 3.5 10Z" fill="#34c26b" />
      <path d="M3.5 10 16 17v12.5L3.5 22.5Z" fill="#8b5e3c" />
      <path d="M28.5 10 16 17v12.5l12.5-7Z" fill="#6d4529" />
      <path d="M3.5 10 16 17v3L3.5 13Z" fill="#23a356" />
      <path d="M28.5 10 16 17v3l12.5-7Z" fill="#1c8a48" />
      <path d="M19.5 21.6c0-1.6 1.3-3 2.9-3.7 1.6-.7 2.9.1 2.9 1.7v3.6l-5.8 3.2Z" fill="#2a1a10" />
    </svg>
  );
}
