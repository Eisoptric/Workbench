import { Tabs as TabsPrimitive } from "@base-ui/react/tabs";
import { classes } from "./classes.js";
import { SEGMENT, SEGMENTS } from "./Segmented.js";

/** Tabs: what holds a list of them and says which is chosen. */
export function Tabs({ className, ...props }: TabsPrimitive.Root.Props) {
  return <TabsPrimitive.Root data-slot="tabs" className={classes("flex min-w-0 max-w-full flex-col gap-2", className)} {...props} />;
}

/** The row of tabs. Its own scroll bar would take half its height, so there is none: arrow keys and the wheel move it. */
export function TabsList({ className, ...props }: TabsPrimitive.List.Props) {
  return <TabsPrimitive.List data-slot="tabs-list" className={classes(SEGMENTS, "flex-none overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden", className)} {...props} />;
}

/** One tab. */
export function TabsTrigger({ className, ...props }: TabsPrimitive.Tab.Props) {
  return <TabsPrimitive.Tab data-slot="tabs-trigger" className={classes(SEGMENT, "focus-visible:-outline-offset-2 aria-disabled:pointer-events-none aria-disabled:opacity-50 data-active:bg-raised data-active:text-foreground data-active:shadow-sm", className)} {...props} />;
}
