"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { ChevronRight, Plus } from "lucide-react";

import { NAV_GROUPS, type NavGroup } from "@/components/nav-config";
import { useSession } from "@/components/session-provider";
import { useLocalStorage } from "@/lib/local-storage";
import { cn } from "@/lib/utils";

/**
 * Main navigation.
 *
 * On desktop it is the left floating pillar: an icon column that widens into a
 * labelled panel on hover or keyboard focus (see `.side-pillar` in
 * globals.css). Below `lg` the same list renders inside the mobile drawer with
 * labels always shown, because touch has no hover.
 *
 * The two rarely-used groups start collapsed and remember the user's choice,
 * so forty links do not push the daily pages off a laptop screen.
 */
export function Sidebar({
  variant = "pillar",
  onNavigate,
}: {
  variant?: "pillar" | "drawer";
  onNavigate?: () => void;
}) {
  const pathname = usePathname();
  const { sessionHref } = useSession();
  const drawer = variant === "drawer";

  return (
    <nav
      aria-label="Main"
      className={cn(
        "flex min-h-0 flex-col",
        drawer
          ? "h-full w-full bg-card"
          : "pillar side-pillar side-pillar--left fixed bottom-4 left-4 top-[88px] z-40 overflow-hidden",
      )}
    >
      <div className={cn("shrink-0 p-2", drawer && "pt-4")}>
        <Link
          href="/sessions/new"
          onClick={onNavigate}
          title="Start a new task"
          className="flex h-11 items-center gap-3 overflow-hidden rounded-full bg-primary px-[14px] text-sm font-medium text-primary-foreground shadow-sm transition-colors hover:bg-primary/90"
        >
          <Plus className="size-5 shrink-0" />
          <span className={cn(!drawer && "pillar-label")}>New task</span>
        </Link>
      </div>

      <div className="scrollbar-none min-h-0 flex-1 overflow-y-auto overflow-x-hidden px-2 pb-3">
        {NAV_GROUPS.map((group) => (
          <NavShelf
            key={group.label}
            group={group}
            pathname={pathname}
            drawer={drawer}
            hrefFor={sessionHref}
            onNavigate={onNavigate}
          />
        ))}
      </div>
    </nav>
  );
}

function NavShelf({
  group,
  pathname,
  drawer,
  hrefFor,
  onNavigate,
}: {
  group: NavGroup;
  pathname: string;
  drawer: boolean;
  hrefFor: (pathname: string) => string;
  onNavigate?: () => void;
}) {
  const [stored, setStored] = useLocalStorage(`openburrow.nav.${group.label}`);
  const isActive = (href: string, exact?: boolean) =>
    exact ? pathname === href : pathname === href || pathname.startsWith(`${href}/`);
  const containsActive = group.items.some((item) => isActive(item.href, item.exact));
  // A collapsed shelf that hides the current page would leave the user with no
  // "you are here", so the active page's shelf is always open.
  const open = containsActive || (stored === null ? !group.collapsed : stored === "open");
  const listId = `nav-${group.label.toLowerCase()}`;
  const label = drawer ? "" : "pillar-label";

  return (
    <div className="relative mt-2">
      {/* In the icon column a group is just a hairline; its name appears on expand. */}
      {!drawer ? (
        <div aria-hidden className="pillar-collapsed-only absolute inset-x-3 top-3.5 h-px bg-border" />
      ) : null}
      <button
        type="button"
        aria-expanded={open}
        aria-controls={listId}
        onClick={() => setStored(open ? "closed" : "open")}
        className={cn(
          "flex h-7 w-full items-center gap-1.5 rounded-lg px-3 text-left text-xs font-medium text-muted-foreground hover:text-foreground",
          label,
        )}
      >
        <span>{group.label}</span>
        <ChevronRight aria-hidden className={cn("size-3.5 transition-transform", open && "rotate-90")} />
        <span className="ml-auto tabular-nums">{group.items.length}</span>
      </button>
      {open ? (
        <ul id={listId} className="space-y-0.5">
          {group.items.map((item) => {
            const Icon = item.icon;
            const active = isActive(item.href, item.exact);
            return (
              <li key={item.href}>
                <Link
                  href={hrefFor(item.href)}
                  onClick={onNavigate}
                  aria-current={active ? "page" : undefined}
                  title={item.hint}
                  className={cn(
                    "flex h-10 items-center gap-3 overflow-hidden rounded-full px-[14px] text-sm transition-colors",
                    active
                      ? "bg-accent font-medium text-accent-foreground"
                      : "text-foreground/75 hover:bg-muted hover:text-foreground",
                  )}
                >
                  <Icon className="size-5 shrink-0" />
                  <span className={cn("truncate", label)}>{item.label}</span>
                </Link>
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}
