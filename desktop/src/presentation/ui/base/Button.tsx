import { Button as ButtonPrimitive } from "@base-ui/react/button";
import { cva, type VariantProps } from "class-variance-authority";
import { classes } from "./classes.js";

// From shadcn's Base UI components, keeping only what the app uses; its look comes from styles/theme.css.
const buttonVariants = cva(
  "group/button inline-flex shrink-0 items-center justify-center rounded-md border border-transparent text-sm font-medium whitespace-nowrap transition-colors select-none [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        // One of these in a view: what it is for. Until it can be pressed it is as quiet as the rest.
        default: "bg-primary text-primary-foreground enabled:hover:bg-(--blue-hover) disabled:bg-muted disabled:text-muted-foreground",
        soft: "bg-(--blue-bg) text-primary enabled:hover:bg-primary/18 disabled:opacity-50",
        danger: "bg-(--off-bg) text-destructive enabled:hover:bg-destructive/18 disabled:opacity-50",
        outline: "border-input text-foreground enabled:hover:bg-muted disabled:border-border disabled:text-(--subtle)",
        ghost: "enabled:hover:bg-muted disabled:text-(--subtle)",
      },
      size: {
        default: "h-8 gap-1.5 px-3",
        small: "h-7 gap-1 px-2.5 text-xs",
        // A drawing alone; it needs an aria-label.
        icon: "size-8 p-0",
        "icon-small": "size-7 p-0",
      },
    },
    defaultVariants: { variant: "default", size: "default" },
  },
);

/** A button. */
export function Button({ className, variant, size, ...props }: ButtonPrimitive.Props & VariantProps<typeof buttonVariants>) {
  return <ButtonPrimitive data-slot="button" className={classes(buttonVariants({ variant, size, className }))} {...props} />;
}
