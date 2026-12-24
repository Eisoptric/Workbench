import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { desktop } from "../../application/desktop";
import type { TelemetryExportFormat } from "../../application/telemetry";
import { t } from "../../domain/i18n";
import { Button } from "../ui/base/Button.js";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "../ui/base/Menu.js";
import { Notice } from "../ui/base/Notice.js";
import { Switch } from "../ui/base/Switch.js";
import { Tabs, TabsList, TabsTrigger } from "../ui/base/Tabs.js";
import { ChevronMark, RefreshMark } from "../ui/Icons.js";
import { homeRelative } from "./TelemetryFormat";
import { TraceDetail, TraceList } from "./TelemetryTraces";
import { HINT, Logs, Metrics, Network } from "./TelemetryViews";

type Tab = "traces" | "metrics" | "logs" | "network";

const EXPORTS: { format: TelemetryExportFormat; label: string; detail: string }[] = [
  { format: "workbench", label: "JSON", detail: t("telemetry.json as saved, for this page") },
  { format: "otlp", label: "OTLP JSON", detail: t("JSON Lines for the OpenTelemetry Collector (otlpjsonfile)") },
  { format: "siem", label: "SIEM · ECS NDJSON", detail: t("One event per line for Elastic, Splunk, Sentinel") },
];

function formatTelemetryError(reason: unknown): string {
  const message = reason instanceof Error ? reason.message : "";
  return /not found|cannot get/i.test(message) || message.startsWith("<")
    ? t("This runtime does not serve telemetry yet. Restart it to load the new version.")
    : message || t("Could not reach the runtime");
}

export function Telemetry() {
  const queryClient = useQueryClient();
  const [tab, setTab] = useState<Tab>("traces");
  const [openTrace, setOpenTrace] = useState<string | null>(null);
  const [live, setLive] = useState(true);
  const [actionError, setActionError] = useState("");
  const [downloading, setDownloading] = useState(false);

  const refetchInterval = live ? 3000 : false;
  const statusQuery = useQuery({ queryKey: ["telemetry", "status"], queryFn: () => desktop.telemetry.status(), refetchInterval });
  const tracesQuery = useQuery({ queryKey: ["telemetry", "traces"], queryFn: () => desktop.telemetry.traces(), enabled: tab === "traces" && !openTrace, refetchInterval });
  const metricsQuery = useQuery({ queryKey: ["telemetry", "metrics"], queryFn: () => desktop.telemetry.metrics(), enabled: tab === "metrics", refetchInterval });
  const logsQuery = useQuery({ queryKey: ["telemetry", "logs"], queryFn: () => desktop.telemetry.logs(), enabled: tab === "logs", refetchInterval });
  const networkQuery = useQuery({ queryKey: ["telemetry", "network"], queryFn: () => desktop.telemetry.network(), enabled: tab === "network", refetchInterval });

  const status = statusQuery.data ?? null;
  const traces = tracesQuery.data ?? [];
  const metrics = metricsQuery.data ?? [];
  const logs = logsQuery.data ?? [];
  const network = networkQuery.data ?? null;
  const activeError = statusQuery.error
    ?? (tab === "traces" && !openTrace ? tracesQuery.error : null)
    ?? (tab === "metrics" ? metricsQuery.error : null)
    ?? (tab === "logs" ? logsQuery.error : null)
    ?? (tab === "network" ? networkQuery.error : null);
  const error = actionError || (activeError ? formatTelemetryError(activeError) : "");

  function refresh() {
    setActionError("");
    void queryClient.invalidateQueries({ queryKey: ["telemetry"] });
  }

  async function download(format: TelemetryExportFormat) {
    setDownloading(true);
    try {
      const { blob, filename } = await desktop.telemetry.export(format);
      const url = URL.createObjectURL(blob);
      const link = Object.assign(window.document.createElement("a"), { href: url, download: filename });
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      refresh();
    } catch (reason) {
      setActionError(reason instanceof Error ? reason.message : t("Could not download telemetry"));
    } finally {
      setDownloading(false);
    }
  }

  async function clear() {
    try {
      await desktop.telemetry.clear();
      setOpenTrace(null);
      queryClient.setQueryData(["telemetry", "traces"], []);
      queryClient.setQueryData(["telemetry", "logs"], []);
      refresh();
    } catch (reason) {
      setActionError(reason instanceof Error ? reason.message : t("Could not clear telemetry"));
    }
  }

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2.5">
        <Tabs value={tab} onValueChange={(id) => setTab(id as Tab)}>
          <TabsList>
            {(["traces", "metrics", "logs", "network"] as Tab[]).map((id) => (
              <TabsTrigger key={id} value={id}>
                {id === "traces" ? t("Traces") : id === "metrics" ? t("Metrics") : id === "logs" ? t("Logs") : t("Network")}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
        <div className="flex items-center gap-1.5">
          <label className="mr-1.5 inline-flex cursor-pointer items-center gap-2 text-xs text-muted-foreground" title={t("Refresh every 3 seconds")}>
            {t("Live")}
            <Switch checked={live} onCheckedChange={setLive} aria-label={t("Live")} />
          </label>
          <Button type="button" variant="ghost" size="icon-small" className="text-muted-foreground" onClick={refresh} title={t("Refresh")} aria-label={t("Refresh")}><RefreshMark /></Button>
          <DownloadMenu
            disabled={!status || status.mode === "disabled"}
            busy={downloading}
            savedTo={status?.file ? homeRelative(status.file) : null}
            onPick={(format) => void download(format)}
          />
          <Button type="button" variant="outline" size="small" onClick={() => void clear()} title={t("Empties the page and telemetry.json")}>{t("Clear")}</Button>
        </div>
      </div>

      {status?.mode === "disabled" ? (
        <p className={HINT}>{t("Telemetry is off (OTEL_SDK_DISABLED=true), so nothing is recorded or saved.")}</p>
      ) : null}

      {error ? <Notice tone="bad">{error}</Notice> : null}

      {tab === "traces" ? (
        openTrace ? (
          <TraceDetail traceId={openTrace} live={live} onBack={() => setOpenTrace(null)} />
        ) : (
          <TraceList traces={traces} onOpen={setOpenTrace} />
        )
      ) : null}
      {tab === "metrics" ? <Metrics metrics={metrics} /> : null}
      {tab === "network" ? <Network view={network} /> : null}
      {tab === "logs" ? (
        <Logs
          logs={logs}
          onOpenTrace={(traceId) => {
            setTab("traces");
            setOpenTrace(traceId);
          }}
        />
      ) : null}
    </div>
  );
}

function DownloadMenu(props: {
  disabled: boolean;
  busy: boolean;
  savedTo: string | null;
  onPick: (format: TelemetryExportFormat) => void;
}) {
  return (
    <Menu>
      <MenuTrigger
        disabled={props.disabled || props.busy}
        title={props.savedTo ? t("Saved to {path}", { path: props.savedTo }) : undefined}
        render={<Button type="button" variant="outline" size="small" />}
      >
        {props.busy ? t("Saving…") : t("Download")}
        <ChevronMark className="size-3.5 rotate-90 text-muted-foreground" />
      </MenuTrigger>
      <MenuContent className="w-72">
        {EXPORTS.map((item) => (
          <MenuItem key={item.format} className="flex-col items-start gap-0.5" onClick={() => props.onPick(item.format)}>
            <span className="font-medium">{item.label}</span>
            <span className="text-xs text-muted-foreground">{item.detail}</span>
          </MenuItem>
        ))}
        {props.savedTo ? <div className="mt-1 border-t border-border px-2.5 pt-2 pb-1 text-xs text-muted-foreground [overflow-wrap:anywhere]">{t("Saved to {path}", { path: props.savedTo })}</div> : null}
      </MenuContent>
    </Menu>
  );
}
