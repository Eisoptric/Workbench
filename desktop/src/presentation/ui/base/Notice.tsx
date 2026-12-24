import type { ComponentProps } from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { classes } from "./classes.js";

const noticeVariants = cva("rounded-lg px-3.5 py-2.5 text-xs whitespace-pre-wrap text-foreground", {
  variants: {
    tone: {
      neutral: "bg-muted",
      good: "bg-(--ok-bg)",
      wait: "bg-(--wait-bg)",
      bad: "bg-(--off-bg)",
    },
  },
  defaultVariants: { tone: "neutral" },
});

/** Something to read before going on. A problem is announced to assistive technology. */
export function Notice({ className, tone, ...props }: ComponentProps<"div"> & VariantProps<typeof noticeVariants>) {
  return <div data-slot="notice" role={tone === "bad" ? "alert" : undefined} className={classes(noticeVariants({ tone }), className)} {...props} />;
}
