import { useEffect, useRef, useState } from "react";
import { t } from "../../domain/i18n.js";
import { Button } from "../ui/base/Button.js";
import { PlusMark } from "../ui/Icons.js";

/** Steps the zoom moves through, as a share of the pane's width. */
const ZOOMS = [0.5, 0.75, 1, 1.25, 1.5, 2];

/**
 * A PDF drawn page by page onto canvases by pdf.js, in its own worker. No frame and no plugin: the interface's policy
 * stays as strict as it is, and nothing in the file runs.
 */
export function PdfView(props: { path: string; bytes: Uint8Array; page?: number; onLocate?: (page: number, y: number) => void }) {
  const pages = useRef<HTMLDivElement>(null);
  const target = useRef(props.page);
  target.current = props.page;
  const locate = useRef(props.onLocate);
  locate.current = props.onLocate;
  useEffect(() => {
    if (props.page) pages.current?.children[props.page - 1]?.scrollIntoView({block:"nearest"});
  }, [props.page]);
  const [zoom, setZoom] = useState(2);
  const [count, setCount] = useState<number | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    const holder = pages.current;
    if (!holder) return undefined;
    let dispose: (() => void) | undefined;
    holder.replaceChildren();
    setProblem(null);
    setCount(null);
    void (async () => {
      try {
        const pdfjs = await import("pdfjs-dist");
        const worker = await import("pdfjs-dist/build/pdf.worker.min.mjs?url");
        pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
        // A copy, since the worker takes the buffer it is given.
        if (!live) return;
        const loading = pdfjs.getDocument({ data: props.bytes.slice(), enableXfa: false });
        dispose = () => { void loading.destroy(); };
        const document = await loading.promise;
        if (!live) return;
        setCount(document.numPages);
        // The pane less its padding and a scroll bar, so a page at 100% never scrolls sideways.
        const width = Math.max(100,holder.clientWidth - 52);
        for (let number = 1; number <= document.numPages && live; number += 1) {
          const page = await document.getPage(number);
          const natural = page.getViewport({ scale: 1 });
          const viewport = page.getViewport({ scale: (width / natural.width) * ZOOMS[zoom] });
          const ratio = window.devicePixelRatio || 1;
          const canvas = window.document.createElement("canvas");
          canvas.width = Math.floor(viewport.width * ratio);
          canvas.height = Math.floor(viewport.height * ratio);
          canvas.style.width = `${Math.floor(viewport.width)}px`;
          canvas.style.height = `${Math.floor(viewport.height)}px`;
          canvas.className = "mx-auto mb-4 scroll-mt-4 block bg-white shadow-sm last:mb-0";
          canvas.setAttribute("aria-label", t("Page {page} of {count}", { page: number, count: document.numPages }));
          if (!live) return;
          canvas.onclick = (event) => locate.current?.(number,event.offsetY / canvas.clientHeight * natural.height);
          holder.append(canvas);
          if (target.current === number) canvas.scrollIntoView({block:"nearest"});
          await page.render({ canvas, viewport, transform: ratio === 1 ? undefined : [ratio, 0, 0, ratio, 0, 0] }).promise;
        }
        await loading.destroy();
        dispose = undefined;
      } catch (error) {
        if (live) setProblem(error instanceof Error ? error.message : String(error));
      }
    })();
    return () => {
      live = false;
      dispose?.();
    };
  }, [props.bytes, zoom]);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-10 flex-none items-center border-b border-border pr-2 pl-3.5 text-xs text-muted-foreground">
        <span className="mr-auto">{count === null ? t("Loading…") : count === 1 ? t("1 page") : t("{count} pages", { count })}</span>
        <Button variant="ghost" size="icon-small" title={t("Zoom out")} aria-label={t("Zoom out")} disabled={zoom === 0} onClick={() => setZoom((current) => Math.max(0, current - 1))}>
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true"><path d="M3.5 8h9" /></svg>
        </Button>
        <span className="w-11 text-center tabular-nums">{Math.round(ZOOMS[zoom] * 100)}%</span>
        <Button variant="ghost" size="icon-small" title={t("Zoom in")} aria-label={t("Zoom in")} disabled={zoom === ZOOMS.length - 1} onClick={() => setZoom((current) => Math.min(ZOOMS.length - 1, current + 1))}>
          <PlusMark />
        </Button>
      </div>
      {problem ? <div className="flex-none p-4 text-sm text-destructive">{t("This PDF could not be shown: {reason}", { reason: problem })}</div> : null}
      <div ref={pages} className="min-h-0 flex-1 overflow-auto bg-panel px-4 py-4" role="document" aria-label={props.path} />
    </div>
  );
}
