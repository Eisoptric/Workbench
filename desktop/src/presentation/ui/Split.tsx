import { Activity, useCallback, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { paneLimits } from "../../domain/panes.js";
import { classes } from "./base/classes.js";
import { t } from "../../domain/i18n.js";

/** Reads a remembered size; it only sets where a splitter starts. */
function rememberedSize(key: string, fallback: number): number {
  try {
    const saved = Number(localStorage.getItem(`workbench-split-${key}`));
    return Number.isFinite(saved) && saved > 0 ? saved : fallback;
  } catch {
    return fallback;
  }
}

/**
 * A main area and a side pane with a splitter between them, by mouse or arrow keys. `side` is where the pane sits; a
 * closed pane takes no room and leaves the main area as it is.
 */
export function Split(props: {
  id: string;
  side: "left" | "right" | "bottom";
  size: number;
  minimum?: number;
  open?: boolean;
  label: string;
  pane: ReactNode;
  onDismiss?: () => void;
  children: ReactNode;
}) {
  const { id, side, minimum = 120 } = props;
  const [preferred, setSize] = useState(() => rememberedSize(id, props.size));
  const dragging = useRef<{ start: number; size: number } | null>(null);
  const vertical = side === "bottom";

  const host = useRef<HTMLDivElement>(null);
  const [available, setAvailable] = useState(0);
  useLayoutEffect(() => {
    const element = host.current!;
    const measure = () => setAvailable(vertical ? element.clientHeight : element.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [vertical]);
  const overlay = Boolean(props.onDismiss && available && available < 880);
  const { min, max, size } = paneLimits(id, available, minimum, preferred);

  const apply = useCallback(
    (next: number) => {
      const bounded = Math.round(Math.min(Math.max(next, min), max));
      setSize(bounded);
      try {
        localStorage.setItem(`workbench-split-${id}`, String(bounded));
      } catch {
        // Only where the splitter starts next time.
      }
    },
    [id, min, max],
  );

  const position = (event: PointerEvent) => (vertical ? event.clientY : event.clientX);
  const growsWith = side === "left" ? 1 : -1;

  function onPointerDown(event: PointerEvent<HTMLDivElement>) {
    event.currentTarget.setPointerCapture(event.pointerId);
    dragging.current = { start: position(event), size };
  }

  function onPointerMove(event: PointerEvent<HTMLDivElement>) {
    if (dragging.current) apply(dragging.current.size + (position(event) - dragging.current.start) * growsWith);
  }

  function onKeyDown(event: KeyboardEvent) {
    const forward = vertical ? "ArrowDown" : "ArrowRight";
    const backward = vertical ? "ArrowUp" : "ArrowLeft";
    if (event.key === forward) apply(size + 24 * growsWith);
    else if (event.key === backward) apply(size - 24 * growsWith);
    else return;
    event.preventDefault();
  }

  const open = props.open ?? true;
  const pane = (
    <section onKeyDown={(event) => {
      if (overlay && event.key === "Escape" && !event.defaultPrevented && !event.nativeEvent.isComposing) props.onDismiss?.();
    }} className={classes("flex min-h-0 min-w-0 flex-none flex-col overflow-hidden", overlay && "absolute inset-y-0 right-0 z-20 w-[min(360px,90%)] border-l border-border bg-background shadow-xl")} aria-label={props.label} style={overlay ? undefined : vertical ? { height: size } : { width: size }}>
      {props.pane}
    </section>
  );
  // Keep a draft in the assistant while closed, without keeping its network subscriptions alive.
  const visiblePane = props.onDismiss ? <Activity mode={open ? "visible" : "hidden"}>{pane}</Activity> : open ? pane : null;
  const splitter = open && !overlay ? (
    <div
      className={classes("z-2 flex-none touch-none bg-[linear-gradient(var(--line),var(--line))] bg-no-repeat hover:bg-info/15 focus-visible:bg-info/15", vertical ? "-my-0.5 h-[5px] cursor-row-resize bg-[length:100%_1px] bg-center" : "-mx-0.5 w-[5px] cursor-col-resize bg-[length:1px_100%] bg-center")}
      role="separator"
      tabIndex={0}
      aria-label={t("Resize {pane}", { pane: props.label })}
      aria-orientation={vertical ? "horizontal" : "vertical"}
      aria-valuenow={size}
      aria-valuemin={min}
      aria-valuemax={max}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onLostPointerCapture={() => {
        dragging.current = null;
      }}
      onKeyDown={onKeyDown}
    />
  ) : null;

  return (
    <div ref={host} data-split={id} className={classes("relative flex min-h-0 min-w-0 flex-1", vertical && "flex-col")}>
      {side === "left" ? visiblePane : null}
      {side === "left" ? splitter : null}
      <div inert={open && overlay} className="flex min-h-0 min-w-0 flex-1 flex-col">{props.children}</div>
      {open && overlay ? <button type="button" className="absolute inset-0 z-10 bg-foreground/10" aria-label={t("Hide the research assistant")} onClick={props.onDismiss} /> : null}
      {side !== "left" ? splitter : null}
      {side !== "left" ? visiblePane : null}
    </div>
  );
}
