"use client";

import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";
import * as React from "react";

import { cn } from "@/lib/utils";

/**
 * Button.
 *
 * Sizes are `sm` and `default` only. A `lg` button was removed because nothing
 * used it, and a variant that exists but is unused is a variant that gets used
 * once, inconsistently, and then has to be supported forever.
 */
const buttonVariants = cva(
  [
    // Pill buttons with a solid drop that disappears on press, so a click
    // visibly "sinks" the block.
    "inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-full",
    "text-sm font-semibold transition-[background-color,color,box-shadow,transform] duration-100",
    "active:translate-y-[2px]",
    // Disabled must not look merely faded — it must not respond. `pointer-events-none`
    // is what stops a disabled button from still firing its parent's handlers.
    "disabled:pointer-events-none disabled:opacity-50",
    "[&_svg]:pointer-events-none [&_svg]:size-3.5 [&_svg]:shrink-0",
  ].join(" "),
  {
    variants: {
      variant: {
        default:
          "bg-primary text-primary-foreground shadow-[0_3px_0_#a8285a] hover:bg-primary/92 active:shadow-none",
        outline:
          "border-2 border-block-edge bg-card text-foreground shadow-[0_3px_0_var(--block-drop)] hover:bg-muted active:shadow-none",
        secondary: "bg-secondary text-secondary-foreground hover:bg-secondary/70",
        ghost: "text-foreground/80 hover:bg-muted hover:text-foreground active:translate-y-0",
        destructive:
          "bg-destructive text-destructive-foreground shadow-[0_3px_0_#8f1d14] hover:bg-destructive/90 active:shadow-none",
        link: "text-primary underline-offset-4 hover:underline active:scale-100",
      },
      size: {
        default: "h-10 px-4",
        sm: "h-8 px-3.5 text-[13px]",
        icon: "size-10",
        "icon-sm": "size-8",
      },
    },
    defaultVariants: { variant: "default", size: "default" },
  },
);

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {
  /** Render as the child element instead of a `<button>`. For links. */
  asChild?: boolean;
}

export function Button({
  className,
  variant,
  size,
  asChild = false,
  ...props
}: ButtonProps) {
  const Component = asChild ? Slot : "button";
  return (
    <Component
      className={cn(buttonVariants({ variant, size }), className)}
      {...props}
    />
  );
}

export { buttonVariants };
