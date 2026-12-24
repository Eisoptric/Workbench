import type { ComponentProps } from "react";
import { Input as InputPrimitive } from "@base-ui/react/input";
import { classes } from "./classes.js";

/** A line of text. What is typed is ink wherever it stands, and only what is suggested is quiet. */
export function Input({ className, ...props }: ComponentProps<"input">) {
  return <InputPrimitive data-slot="input" className={classes("h-8 w-full min-w-0 rounded-md border border-input bg-field px-2.5 py-1 text-sm text-ellipsis text-foreground transition-[border-color,box-shadow] outline-none placeholder:text-muted-foreground focus-visible:border-primary focus-visible:ring-3 focus-visible:ring-(--focus) disabled:cursor-default disabled:opacity-50", className)} {...props} />;
}
