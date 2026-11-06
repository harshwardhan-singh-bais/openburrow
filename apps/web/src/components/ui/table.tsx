import * as React from "react";

import { cn } from "@/lib/utils";

/**
 * Table primitives.
 *
 * Not a data grid. There is no sorting, no virtualisation, no column resizing —
 * because every table in this app is under a hundred rows and adding a grid
 * library for that would be a large dependency carrying a large behaviour change
 * the first time it is upgraded.
 *
 * If a table here ever needs virtualisation, that is the signal to reconsider,
 * not to add a prop.
 */
export function Table({ className, ...props }: React.ComponentProps<"table">) {
  return (
    <div className="w-full overflow-x-auto scrollbar-slim">
      <table
        className={cn("w-full caption-bottom border-collapse text-sm", className)}
        {...props}
      />
    </div>
  );
}

export function TableHeader({ className, ...props }: React.ComponentProps<"thead">) {
  return <thead className={cn("", className)} {...props} />;
}

export function TableBody({ className, ...props }: React.ComponentProps<"tbody">) {
  return <tbody className={cn("[&_tr:last-child]:border-0", className)} {...props} />;
}

export function TableRow({ className, ...props }: React.ComponentProps<"tr">) {
  return (
    <tr
      className={cn(
        "transition-colors hover:bg-accent/40 data-[state=selected]:bg-accent [&>td:first-child]:rounded-l-xl [&>td:last-child]:rounded-r-xl",
        className,
      )}
      {...props}
    />
  );
}

export function TableHead({ className, ...props }: React.ComponentProps<"th">) {
  return (
    <th
      className={cn(
        "h-11 whitespace-nowrap px-4 text-left align-middle text-[13px] font-semibold text-muted-foreground",
        className,
      )}
      {...props}
    />
  );
}

export function TableCell({ className, ...props }: React.ComponentProps<"td">) {
  return (
    <td className={cn("px-4 py-3 align-middle", className)} {...props} />
  );
}

export function TableCaption({ className, ...props }: React.ComponentProps<"caption">) {
  return (
    <caption
      className={cn("mt-2 text-xs text-muted-foreground", className)}
      {...props}
    />
  );
}
