import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

/** Class names joined, with the later of two conflicting Tailwind classes winning. */
export function classes(...values: ClassValue[]): string {
  return twMerge(clsx(values));
}

/** The row someone is on, in any list: one look for it, wherever the list is. */
export const CHOSEN_ROW = "bg-selected text-foreground";
