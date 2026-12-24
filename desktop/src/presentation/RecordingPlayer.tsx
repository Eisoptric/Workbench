import { useEffect, useRef, useState, type CSSProperties } from "react";
import { desktop } from "../application/desktop";
import { t } from "../domain/i18n";
import { Button } from "./ui/base/Button.js";
import { Notice } from "./ui/base/Notice.js";

const FPS = 10;

/**
 * Plays a browser recording an agent made (JPEG frames the runtime serves) at 10 fps, with a scrubber; "Export
 * MP4" asks the runtime to run ffmpeg when it is installed.
 */
export function RecordingPlayer(props: { runId: string; name: string; frames: number; seconds?: number }) {
  const [urls, setUrls] = useState<string[]>([]);
  const [at, setAt] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [exported, setExported] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const created = useRef<string[]>([]);

  // Frames load in order, so playback can start before the last one is in.
  useEffect(() => {
    let cancelled = false;
    created.current = [];
    setUrls([]);
    setAt(0);
    if (!props.frames) return;
    setLoading(true);
    void (async () => {
      const list: string[] = [];
      for (let index = 1; index <= props.frames; index += 1) {
        if (cancelled) return;
        try {
          const url = URL.createObjectURL(await desktop.runs.recordingFrame(props.runId, props.name, index));
          created.current.push(url);
          list.push(url);
          if (index === 1 || index % 10 === 0 || index === props.frames) setUrls([...list]);
        } catch {
          break;
        }
      }
      if (!cancelled) setLoading(false);
    })();
    return () => {
      cancelled = true;
      for (const url of created.current) URL.revokeObjectURL(url);
    };
  }, [props.runId, props.name, props.frames]);

  useEffect(() => {
    if (!playing || !urls.length) return;
    const timer = window.setInterval(() => {
      setAt((current) => {
        if (current + 1 >= urls.length) {
          setPlaying(false);
          return current;
        }
        return current + 1;
      });
    }, 1000 / FPS);
    return () => window.clearInterval(timer);
  }, [playing, urls.length]);

  async function exportMp4() {
    setError("");
    try {
      const result = await desktop.runs.exportRecording(props.runId, props.name);
      setExported(result.path);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : t("Could not export"));
    }
  }

  const last = Math.max(0, urls.length - 1);
  const shown = Math.min(at, last);
  const frame = urls[shown];
  return (
    <div className="my-1 max-w-[640px] min-w-0 overflow-hidden rounded-lg bg-card">
      <div className="flex min-h-30 items-center justify-center bg-black">
        {frame ? <img className="block h-auto w-full" src={frame} alt={t("Recording {name}, frame {frame}", { name: props.name, frame: at + 1 })} /> : <span className="text-xs text-white/75">{loading ? t("Loading frames…") : t("No frames")}</span>}
      </div>
      <div className="flex flex-wrap items-center gap-x-2 p-1.5 text-xs text-muted-foreground">
        <Button variant="ghost" size="small" className="text-foreground" disabled={!urls.length} onClick={() => { if (at + 1 >= urls.length) setAt(0); setPlaying((value) => !value); }}>
          {playing ? t("Pause") : t("Play")}
        </Button>
        {/* On a line of its own, over the buttons: beside them it left no room for a long recording's time. */}
        <input className="order-first mx-2.75 mt-0.5 flex-[1_0_calc(100%-22px)]" type="range" disabled={!urls.length} min={0} max={last} value={shown} style={{ "--at": `${last ? (shown / last) * 100 : 0}%` } as CSSProperties} onChange={(event) => { setPlaying(false); setAt(Number(event.target.value)); }} aria-label={t("Frame")} />
        <span className="ml-auto px-2.5 tabular-nums empty:hidden">{[urls.length ? `${at + 1} / ${props.frames}` : "", props.seconds ? t("{seconds}s", { seconds: props.seconds }) : ""].filter(Boolean).join(" · ")}</span>
        {exported ? <span className="px-2.5" title={exported}>{t("MP4 saved")}</span> : <Button variant="ghost" size="small" onClick={() => void exportMp4()}>{t("Export MP4")}</Button>}
      </div>
      {error ? <Notice tone="bad" className="rounded-none">{error}</Notice> : null}
    </div>
  );
}
