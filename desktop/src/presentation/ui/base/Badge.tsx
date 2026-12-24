import type { ComponentProps } from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { classes } from "./classes.js";

const badgeVariants = cva("inline-flex w-fit shrink-0 items-center justify-center gap-1 rounded-full font-medium whitespace-nowrap", {
  variants: {
    // Each tint is a color of its own, so the word on it reads the same on the page, in a card and in a dialog.
    tone: {
      neutral: "bg-muted text-muted-foreground",
      accent: "bg-(--blue-bg) text-primary",
      good: "bg-(--ok-bg) text-good",
      wait: "bg-(--wait-bg) text-wait",
      bad: "bg-(--off-bg) text-destructive",
      info: "bg-(--blue-bg) text-info",
      violet: "bg-(--violet-bg) text-violet",
    },
    size: {
      default: "h-5 px-2 text-xs",
      small: "h-[18px] px-1.5 text-2xs",
    },
  },
  defaultVariants: { tone: "neutral", size: "default" },
});

/** A short word about a state. It says it in words, so nothing rests on its color. */
export function Badge({ className, tone, size, ...props }: ComponentProps<"span"> & VariantProps<typeof badgeVariants>) {
  return <span data-slot="badge" className={classes(badgeVariants({ tone, size }), className)} {...props} />;
}
