import type { ComponentProps } from "react";
import { classes } from "./classes.js";

/** Several lines of text, as tall as what is in them. */
export function Textarea({ className, ...props }: ComponentProps<"textarea">) {
  return <textarea data-slot="textarea" className={classes("flex field-sizing-content min-h-16 w-full rounded-md border border-input bg-field px-2.5 py-2 text-sm text-foreground transition-[border-color,box-shadow] outline-none placeholder:text-muted-foreground focus-visible:border-primary focus-visible:ring-3 focus-visible:ring-(--focus) disabled:cursor-default disabled:opacity-50", className)} {...props} />;
}
