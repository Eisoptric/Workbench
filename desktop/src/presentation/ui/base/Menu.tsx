import { Menu as MenuPrimitive } from "@base-ui/react/menu";
import { CheckMark } from "../Icons.js";
import { classes } from "./classes.js";

/** A list of actions that opens from a button. */
export const Menu = MenuPrimitive.Root;

/** What opens the menu. */
export function MenuTrigger({ className, ...props }: MenuPrimitive.Trigger.Props) {
  return <MenuPrimitive.Trigger data-slot="menu-trigger" className={classes("cursor-pointer rounded-md", className)} {...props} />;
}

/** The list, under the end of what opens it, or under its start when that is a wide button at the left of a page. */
export function MenuContent({ className, align = "end", ...props }: MenuPrimitive.Popup.Props & { align?: "start" | "end" }) {
  return (
    <MenuPrimitive.Portal>
      <MenuPrimitive.Positioner sideOffset={6} align={align} className="isolate z-50">
        <MenuPrimitive.Popup data-slot="menu-content" className={classes("max-h-(--available-height) min-w-36 origin-(--transform-origin) overflow-y-auto rounded-[10px] bg-popover p-1 text-popover-foreground shadow-md ring-1 ring-foreground/8 transition-[opacity,scale] duration-150 ease-(--ease) outline-none data-ending-style:opacity-0 data-ending-style:duration-100 data-starting-style:scale-[.98] data-starting-style:opacity-0", className)} {...props} />
      </MenuPrimitive.Positioner>
    </MenuPrimitive.Portal>
  );
}

/** One action. */
export function MenuItem({ className, ...props }: MenuPrimitive.Item.Props) {
  return <MenuPrimitive.Item data-slot="menu-item" className={classes("flex cursor-default items-center gap-2 rounded-sm px-2.5 py-1.5 text-sm outline-none select-none data-disabled:opacity-50 data-highlighted:bg-muted", className)} {...props} />;
}

/** One thing to switch on or off, with why it cannot be at its end. The list stays open. */
export function MenuCheckboxItem({ className, children, hint, ...props }: MenuPrimitive.CheckboxItem.Props & { hint?: string }) {
  return (
    <MenuPrimitive.CheckboxItem data-slot="menu-checkbox-item" className={classes("group/item flex cursor-default items-center gap-2 rounded-sm px-2 py-1.5 text-sm outline-none select-none data-disabled:text-muted-foreground data-highlighted:bg-muted", className)} {...props}>
      <span className="grid size-4 flex-none place-items-center rounded-[4px] border border-input bg-field text-primary-foreground group-data-checked/item:border-primary group-data-checked/item:bg-primary group-data-disabled/item:opacity-50">
        <MenuPrimitive.CheckboxItemIndicator className="grid place-content-center"><CheckMark className="size-3" /></MenuPrimitive.CheckboxItemIndicator>
      </span>
      {children}
      {hint ? <small className="ml-auto pl-4 text-xs text-muted-foreground">{hint}</small> : null}
    </MenuPrimitive.CheckboxItem>
  );
}
