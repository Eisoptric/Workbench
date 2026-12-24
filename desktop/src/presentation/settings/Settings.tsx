import { useEffect, useRef, useState, type ReactNode } from "react";
import { desktop } from "../../application/desktop";
import { OlderFeatures } from "./OlderFeatures";
import { PermissionsPage } from "./Permissions";
import { HooksPage } from "./Hooks";
import { PluginsPage } from "./Plugins";
import type { Agent, LogLine, Mcp, Model, Profile, Project, Rag, RuntimeInfo } from "../../domain/model";
import { UsageBilling } from "./UsageBilling";
import { Telemetry } from "./Telemetry";
import { About } from "./About";
import { Button } from "../ui/base/Button.js";
import { CHOSEN_ROW, classes } from "../ui/base/classes.js";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "../ui/base/Dialog.js";
import { Choice } from "../ui/base/Field.js";
import { Notice } from "../ui/base/Notice.js";
import { Textarea } from "../ui/base/Textarea.js";
import { CloseMark } from "../ui/Icons.js";
import { RowActions, RowDescription, RowError, RowLabel, RowText, SettingsCard, SettingsRow } from "./Parts";
import { formatClock } from "./TelemetryFormat";
import { shortcut, t } from "../../domain/i18n";
import type { Density } from "../../domain/study-scope.js";
import { General } from "./GeneralPage";
import { LlmPage } from "./LlmPage";
import { McpPage } from "./McpPage";
import { ProjectSettingsTab } from "./ProjectSettingsTab";

export { LlmPage } from "./LlmPage";
export { ClaudeCodeLogin, CodexLogin, ProgramGate } from "./ProgramAccess";

export type SettingsPage =
  | "settings"
  | "usage"
  | "llm"
  | "mcp"
  | "telemetry"
  | "logs"
  | "information"
  | "memory"
  | "permissions"
  | "hooks"
  | "plugins"
  | "shortcuts"
  | "older";

const GROUPS: { title: string; items: [SettingsPage, string, string][] }[] = [
  {
    title: t("Settings"),
    items: [
      ["settings", t("General"), t("Execution, appearance, and workspace")],
      ["llm", t("Models"), t("LLM providers & models")],
      ["mcp", t("MCP & Skills"), t("Tool servers & knowledge sources")],
      ["usage", t("Usage & Billing"), t("Token spend & costs")],
      ["memory", t("Memory"), t("What the app remembers across chats")],
      ["permissions", t("Permissions"), t("What agents may do without asking")],
      ["hooks", t("Hooks"), t("Commands around tool calls and turns")],
      ["plugins", t("Plugins"), t("Bundles of skills, hooks and MCP servers")],
    ],
  },
  {
    title: t("System"),
    items: [
      ["telemetry", t("Telemetry"), t("OpenTelemetry traces & logs")],
      ["logs", t("Logs"), t("Live runtime event stream")],
      ["information", t("About"), t("What the app is and how it fits together")],
    ],
  },
];

export function Settings(props: {
  initialPage?: SettingsPage;
  /** Opens on one project's page (the chat's rules chip). */
  initialProjectId?: string | null;
  agents: { id: string; name: string; status: string }[];
  agent: Agent | null;
  models: Model[];
  mcp: Mcp[];
  rag: Rag[];
  projects?: Project[];
  onClose: () => void;
  onChanged: () => Promise<void>;
  onPatchAgent: (patch: Partial<Agent>) => Promise<void>;
  onProfile: (profile: Profile) => void;
  onProjectRemoved?: () => void;
  theme?: "light" | "dark";
  onSetTheme?: (theme: "light" | "dark") => void;
  density?: Density;
  onSetDensity?: (density: Density) => void;
  onToggleTheme?: () => void;
}) {
  const [page, setPage] = useState<SettingsPage>(props.initialPage ?? "settings");
  const paneRef = useRef<HTMLDivElement | null>(null);
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [info, setInfo] = useState<RuntimeInfo | null>(null);
  const [logs, setLogs] = useState<LogLine[]>([]);
  const [error, setError] = useState("");

  useEffect(() => {
    if (props.initialPage) {
      setPage(props.initialPage);
      setSelectedProjectId(props.initialProjectId ?? null);
    }
  }, [props.initialPage, props.initialProjectId]);

  // Each page starts at its top.
  useEffect(() => {
    paneRef.current?.scrollTo({ top: 0 });
  }, [page, selectedProjectId]);

  async function load() {
    const next = await desktop.admin.console();
    setProfile(next.profile);
    props.onProfile(next.profile);
    setInfo(next.information);
    setLogs(next.logs);
  }

  useEffect(() => {
    void load().catch((reason: unknown) => setError(reason instanceof Error ? reason.message : t("Could not load settings")));
  }, [props.models, props.agents]);

  const selectedProject = selectedProjectId ? props.projects?.find((p) => p.id === selectedProjectId) : null;
  const currentMeta = selectedProject
    ? ["project", selectedProject.name, t("Project settings and rules")]
    : page === "shortcuts"
      ? ["shortcuts", t("Shortcuts"), t("Quick keyboard shortcuts for the app")]
      : page === "older"
        ? ["older", t("Still running"), t("What the earlier interface set going")]
      : GROUPS.flatMap((group) => group.items).find(([id]) => id === page);

  /** Goes to a page, or to a project's own, with nothing left of what went wrong on the last one. */
  function goTo(next: SettingsPage, project: string | null = null) {
    setPage(next);
    setSelectedProjectId(project);
    setError("");
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open) props.onClose(); }}>
      {/* In the dark a card on a dialog is the very gray of a hairline on the page, so the lines here are a step lighter. */}
      <DialogContent initialFocus={paneRef} className="h-[min(740px,88vh)] w-[min(980px,94vw)] max-w-[min(980px,94vw)] grid-cols-[208px_minmax(0,1fr)] grid-rows-[minmax(0,1fr)] gap-0 overflow-hidden p-0 dark:[--line:var(--line-strong)] sm:max-w-[min(980px,94vw)] max-[760px]:grid-cols-[164px_minmax(0,1fr)]">
        <Button
          variant="ghost"
          size="icon-small"
          className="absolute top-3 right-3 z-20 bg-popover text-muted-foreground"
          type="button"
          onClick={props.onClose}
          title={t("Close (Esc)")}
          aria-label={t("Close settings")}
        >
          <CloseMark />
        </Button>

        <aside className="flex min-h-0 flex-col bg-panel px-2 pt-4.5 pb-2.5">
          <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto">
            {GROUPS.map((group) => (
              <div className={RAIL_LINKS} key={group.title}>
                <div className={RAIL_GROUP}>{group.title}</div>
                {group.items.map(([id, label]) => (
                  <RailLink key={id} active={page === id && !selectedProjectId} onClick={() => goTo(id)}>
                    <span>{label}</span>
                    {id === "llm" ? <RailCount>{props.models.length}</RailCount> : null}
                    {id === "mcp" ? <RailCount>{props.mcp.length}</RailCount> : null}
                  </RailLink>
                ))}
              </div>
            ))}

            {props.projects && props.projects.length > 0 ? (
              <div className={RAIL_LINKS}>
                <div className={RAIL_GROUP}>{t("Projects")}</div>
                {props.projects.map((proj) => (
                  <RailLink key={proj.id} active={selectedProjectId === proj.id} onClick={() => goTo(page, proj.id)}>
                    <span className="truncate">{proj.name}</span>
                  </RailLink>
                ))}
              </div>
            ) : null}
          </div>

          <div className={classes(RAIL_LINKS, "mt-2 flex-none border-t border-border pt-2")}>
            <RailLink active={page === "shortcuts" && !selectedProjectId} onClick={() => goTo("shortcuts")}>
              <span>{t("Shortcuts")}</span>
            </RailLink>
            <RailLink active={page === "older" && !selectedProjectId} onClick={() => goTo("older")}>
              <span>{t("Still running")}</span>
            </RailLink>
          </div>
        </aside>

        <div className="min-h-0 overflow-y-auto px-8.5 pt-7 pb-12 outline-none [scrollbar-gutter:stable] max-[760px]:px-5 max-[760px]:pr-10" ref={paneRef} tabIndex={-1}>
          <header className="mb-6 pr-6">
            <DialogTitle id="settings-dialog-title" className="page-heading text-[28px]! [&:lang(zh-Hant)]:text-[23px]!">{currentMeta?.[1] ?? t("Settings")}</DialogTitle>
            {currentMeta?.[2] ? <DialogDescription className="page-lead mt-1 text-[16px]! [&:lang(zh-Hant)]:text-[14px]!">{currentMeta[2]}</DialogDescription> : null}
          </header>

          {/* What failed is said where the page has been scrolled to, not only at its top. */}
          {error ? <Notice tone="bad" className="sticky top-3 z-10 mb-5">{error}</Notice> : null}

          <div className="flex flex-col gap-7">
            {selectedProject ? (
              <ProjectSettingsTab
                key={selectedProject.id}
                onRemoved={props.onProjectRemoved}
                project={selectedProject}
                onError={setError}
              />
            ) : page === "shortcuts" ? (
              <ShortcutsTab />
            ) : (
              <>
                {page === "usage" ? <UsageBilling refreshOn={[props.models, props.agents]} /> : null}
                {page === "memory" ? <Memory projects={props.projects ?? []} /> : null}
                {page === "permissions" ? <PermissionsPage projects={props.projects ?? []} agents={props.agents} onError={setError} /> : null}
                {page === "hooks" ? <HooksPage projects={props.projects ?? []} onError={setError} /> : null}
                {page === "plugins" ? <PluginsPage onError={setError} /> : null}
                {page === "mcp" ? (
                  <McpPage
                    agent={props.agent}
                    mcp={props.mcp}
                    rag={props.rag}
                    onToggle={props.onPatchAgent}
                    onChanged={async () => { await props.onChanged(); await load(); }}
                    onError={setError}
                  />
                ) : null}
                {page === "llm" ? (
                  <LlmPage
                    models={props.models}
                    onChanged={async () => { await props.onChanged(); await load(); }}
                    onError={setError}
                  />
                ) : null}
                {page === "information" && info ? (
                  <About
                    info={info}
                    onRerunOnboarding={() => void desktop.admin.updateSettings({ onboardedAt: null }).then((next) => { props.onProfile(next); props.onClose(); })}
                  />
                ) : null}
                {page === "logs" ? <Logs lines={logs} onReload={() => void load()} /> : null}
                {page === "telemetry" ? <Telemetry /> : null}
                {page === "older" ? <OlderFeatures onError={setError} /> : null}
                {page === "settings" && profile ? (
                  <General
                    profile={profile}
                    models={props.models}
                    theme={props.theme}
                    onSetTheme={props.onSetTheme}
                    density={props.density}
                    onSetDensity={props.onSetDensity}
                    onToggleTheme={props.onToggleTheme}
                    onSaved={async (next) => { setProfile(next); props.onProfile(next); await load(); }}
                    onError={setError}
                  />
                ) : null}
              </>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** A group of pages in the rail, and its name. The pages are set as the app's own are, in the rail beside every screen. */
const RAIL_LINKS = "flex flex-col gap-px";
const RAIL_GROUP = "px-2.5 pb-1 text-2xs font-medium text-muted-foreground";

/** A page of settings in the rail. */
function RailLink(props: { active: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="small"
      aria-current={props.active ? "page" : undefined}
      className={classes("w-full justify-between gap-2 text-sm font-normal text-muted-foreground enabled:hover:text-foreground", props.active && classes(CHOSEN_ROW, "font-semibold enabled:hover:bg-selected"))}
      onClick={props.onClick}
    >
      {props.children}
    </Button>
  );
}

/** How many of something a page of settings holds. */
function RailCount(props: { children: ReactNode }) {
  return <small className="text-2xs font-normal text-muted-foreground tabular-nums">{props.children}</small>;
}

function Memory(props: { projects: Project[] }) {
  const [scope, setScope] = useState("global");
  const [content, setContent] = useState("");
  const [saved, setSaved] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    let current = true;
    desktop.admin.memory(scope).then(
      (result) => {
        if (!current) return;
        setContent(result.content);
        setSaved(result.content);
        setError("");
      },
      (reason: unknown) => current && setError(reason instanceof Error ? reason.message : t("Could not load memory")),
    );
    return () => {
      current = false;
    };
  }, [scope]);

  async function save() {
    try {
      const result = await desktop.admin.saveMemory(scope, content);
      setContent(result.content);
      setSaved(result.content);
      setError("");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : t("Could not save"));
    }
  }

  return (
    <SettingsCard>
      <SettingsRow>
        <RowText>
          <RowLabel>{t("Notes")}</RowLabel>
          <RowDescription>{t("One line per fact. Agents read these at the start of every chat (project notes in that project's chats, user notes everywhere). Delete a line to make the app forget it.")}</RowDescription>
        </RowText>
        <Choice className="w-48" ariaLabel={t("Memory scope")} value={scope} options={[{ value: "global", label: t("About you (every chat)") }, ...props.projects.map((project) => ({ value: project.id, label: project.name }))]} onChange={setScope} />
      </SettingsRow>
      <SettingsRow stacked>
        <Textarea className="min-h-72 resize-y font-mono text-xs field-sizing-fixed" aria-label={t("Memory notes")} value={content} rows={16} placeholder={scope === "global" ? t("Nothing remembered yet. Notes appear after a few turns of chat, or write your own: \"- Prefers short answers\".") : t("Nothing remembered about this project yet.")} onChange={(event) => setContent(event.target.value)} />
        <RowActions>
          <Button type="button" size="small" disabled={content === saved} onClick={() => void save()}>{t("Save")}</Button>
          {content !== saved ? <Button type="button" variant="outline" size="small" onClick={() => setContent(saved)}>{t("Discard")}</Button> : null}
        </RowActions>
      </SettingsRow>
      {error ? <RowError>{error}</RowError> : null}
    </SettingsCard>
  );
}

/** The log filters' choice for everything, since a choice cannot be empty. */
const ALL_LOGS = "all";

/** The runtime's recent lines, oldest first, on the page itself: it scrolls, and not a box inside it. */
function Logs(props: { lines: LogLine[]; onReload: () => void }) {
  const [service, setService] = useState("");
  const [level, setLevel] = useState("");
  const services = [...new Set(props.lines.map((item) => item.service))].sort();
  const rank = { debug: 0, info: 1, warning: 2, error: 3 } as const;
  const shown = props.lines.filter((item) => {
    if (service && item.service !== service) return false;
    if (level && rank[item.level] < rank[level as keyof typeof rank]) return false;
    return true;
  });
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <Choice className="w-40" ariaLabel={t("Service")} value={service || ALL_LOGS} options={[{ value: ALL_LOGS, label: t("All services") }, ...services.map((name) => ({ value: name, label: name }))]} onChange={(next) => setService(next === ALL_LOGS ? "" : next)} />
        <Choice
          className="w-40"
          ariaLabel={t("Level")}
          value={level || ALL_LOGS}
          options={[{ value: ALL_LOGS, label: t("All levels") }, { value: "info", label: t("Info and up") }, { value: "warning", label: t("Warnings and up") }, { value: "error", label: t("Errors") }]}
          onChange={(next) => setLevel(next === ALL_LOGS ? "" : next)}
        />
        <Button variant="outline" type="button" onClick={props.onReload}>{t("Refresh")}</Button>
      </div>
      {shown.length === 0 ? (
        <p className="text-xs text-muted-foreground">{t("No log lines matching filter.")}</p>
      ) : (
        <div className="rounded-lg bg-card px-4 py-3 font-mono text-xs">
          {shown.map((item) => (
            <div className={classes("grid grid-cols-[92px_76px_60px_minmax(0,1fr)] gap-3 py-0.5", item.level === "debug" && "text-muted-foreground", item.level === "warning" && "text-wait", item.level === "error" && "text-destructive")} key={item.seq}>
              <span className="text-muted-foreground" title={item.ts}>{formatClock(Date.parse(item.ts))}</span>
              <span className="truncate text-muted-foreground" title={item.service}>{item.service}</span>
              <span>{item.level}</span>
              <span className="[overflow-wrap:anywhere]">{item.message}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function ShortcutsTab() {
  const shortcuts = [
    [shortcut("⌘ K"), t("Commands")],
    [t("⌘ 1 to 7"), t("Go to a screen")],
    [shortcut("⌘ J"), t("Show or hide the research assistant")],
    [shortcut("⌘ S"), t("Save the open file")],
    [shortcut("⌘ ,"), t("Open Settings")],
    ["Enter", t("Send a message")],
    ["Shift + Enter", t("New line in a message")],
    ["Esc", t("Close popups")],
  ];
  return (
    <SettingsCard>
      {shortcuts.map(([keys, label]) => (
        <SettingsRow key={keys} className="py-2.5">
          <RowText className="text-sm">{label}</RowText>
          <kbd className="rounded-sm border border-input bg-field px-1.75 py-px font-sans text-xs text-muted-foreground">{keys}</kbd>
        </SettingsRow>
      ))}
    </SettingsCard>
  );
}
