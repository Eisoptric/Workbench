import { useCallback, useEffect, useMemo, useState, type ReactNode, type ReactElement } from "react";
import lightMark from "../../assets/eisoptric-mark-vellum.svg";
import darkMark from "../../assets/eisoptric-mark-nocturne.svg";
import vellum from "../../assets/eisoptric-glyph-vellum.svg";
import nocturne from "../../assets/eisoptric-glyph-nocturne.svg";
import { desktop } from "../../application/desktop.js";
import { onExampleStudy, openExampleStudy } from "../../application/example-study.js";
import { shortcut, t } from "../../domain/i18n.js";
import { firstLaunchSteps, isWorkScreen, quitQuestion, screenLabels, statusText, windowTitle } from "../../domain/workbench.js";
import type { Model, Profile, Project } from "../../domain/model.js";
import { askToConfirm } from "../../infrastructure/confirm.js";
import { useRuntimeStatus } from "./useRuntimeStatus.js";
import { syncWindowControls } from "../../infrastructure/window-controls.js";
import { AccessDialog, chooseFolder, homeShortened } from "../ProjectAccess.js";
import {
  AssistantIcon,
  BoxIcon,
  CodeIcon,
  DataIcon,
  FlaskIcon,
  GearIcon,
  HomeIcon,
  InspectIcon,
  LineageIcon,
  MoonIcon,
  RailIcon,
  SamplesIcon,
  ShieldIcon,
  SunIcon,
  TasksIcon,
} from "../ui/Icons.js";
import { Button } from "../ui/base/Button.js";
import { Tooltip } from "../ui/base/Tooltip.js";
import { Choice } from "../ui/base/Field.js";
import { Notice } from "../ui/base/Notice.js";
import { Empty, messageOf, type Notify } from "../ui/Parts.js";
import { CommandPalette, type PaletteCommand } from "./CommandPalette.js";
import { Guide } from "./Guide.js";
import { uxShortcut, densityOf, areas, areaOf, readChoice, storeChoice, type Destination, type Subview } from "../../domain/study-scope.js";
import { subLabels, rememberScreen, rememberedScreen, SCREENS, type Screen } from "./navigation.js";
import { RuntimeGate } from "./RuntimeGate.js";
import { BAR_CHOICE } from "./StudyContext.js";
import { classes } from "../ui/base/classes.js";
import { useMedia } from "../ui/useMedia.js";
import { ScreenSwitch } from "./ScreenSwitch.js";
import { SettingsHost } from "./SettingsHost.js";
import { Tour } from "./Tour.js";
import { useNotifications } from "./useNotifications.js";
import { onAskAssistant } from "../../application/assistant-requests.js";

/** An area's row in the rail. Quiet until it is the area you are in; the page itself is the row with a surface under it. */
const RAIL_ITEM =
  "flex h-8 w-full flex-none cursor-pointer appearance-none items-center gap-2.5 rounded-md border-0 bg-transparent px-2.5 text-sm font-medium whitespace-nowrap text-muted-foreground transition-colors hover:bg-muted hover:text-foreground aria-[current=true]:font-semibold aria-[current=true]:text-foreground max-[1080px]:h-9 max-[1080px]:justify-center max-[1080px]:px-0 [&>svg]:flex-none";

/** What the tour and the assistant call a page's place in the rail. */
const placeOf = (page: Destination) => (page === "study" ? "rail-Studio" : `rail-${page}`);

const SCREEN_ICONS: Record<Screen, ReactNode> = {
  Studio: (
    <svg
      width="18"
      height="18"
      viewBox="0 0 18 18"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M2 3h5l2 1.5L11 3h5v12h-5l-2 1-2-1H2zM9 4.5V16M4 7h3m-3 3h3m4-3h3m-3 3h3" />
    </svg>
  ),
  Home: <HomeIcon />,
  Workspace: <CodeIcon />,
  Lineage: <LineageIcon />,
  Experiments: <FlaskIcon />,
  Samples: <SamplesIcon />,
  Data: <DataIcon />,
  Inspect: <InspectIcon />,
  Tasks: <TasksIcon />,
  Protection: <ShieldIcon />,
  Environment: <BoxIcon />,
};

/** Each screen's name as shown. */
const SCREEN_LABELS = screenLabels(t);
const titles = { ...SCREEN_LABELS, ...subLabels };
const groupNames = {
  overview: t("Overview"),
  knowledge: t("Knowledge"),
  experiments: t("Experiments"),
  analysis: t("Analysis"),
  publication: t("Publishing"),
  lab: t("Lab"),
};

function storedTheme(): "light" | "dark" {
  try {
    const saved = localStorage.getItem("workbench-theme");
    if (saved === "light" || saved === "dark") return saved;
  } catch {
    // Falls back on the system's choice.
  }
  return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

/** The short tour the first launch shows; asking for the tour in Commands walks the whole of it. */
const FIRST_LAUNCH = firstLaunchSteps(t);

/** The workbench: one project at a time, its screens, and what every screen shares. */
export function ResearchApp() {
  const [projects, setProjects] = useState<Project[]>([]);
  const [projectId, setProjectId] = useState<string | null>(null);
  const [screen, setScreen] = useState<Screen>(rememberedScreen);
  const [subview, selectView] = useState<Subview>(() => {
    const saved = readChoice("studio");
    return Object.hasOwn(subLabels, saved) ? (saved as Subview) : "study";
  });
  const destination: Destination = screen === "Studio" ? subview : screen;
  const currentGroup = areaOf(destination);
  const [theme, setTheme] = useState(storedTheme);
  const [density, setDensity] = useState(() => densityOf(readChoice("density")));
  const [collapsed, collapse] = useState(() => readChoice("collapsed") === "yes");
  useEffect(() => {
    storeChoice("density", density);
    // On the root, not the frame: lists, menus and dialogs are drawn outside it and take their type from here.
    document.documentElement.dataset.density = density;
    storeChoice("collapsed", collapsed ? "yes" : "no");
  }, [density, collapsed]);
  // With only its drawings showing, the rail says a name beside the one that is pointed at.
  const narrow = useMedia("(max-width: 1080px)");
  const named = (name: string, button: ReactElement) => (collapsed || narrow ? <Tooltip text={name} side="right">{button}</Tooltip> : button);
  const [palette, setPalette] = useState(false);
  const [settings, setSettings] = useState(false);
  // Beside the screens where work is read and written unless closed; on the others, opened when wanted.
  const [assistantAtWork, setAssistantAtWork] = useState(() => !window.matchMedia("(max-width: 951px)").matches);
  const [assistantElsewhere, setAssistantElsewhere] = useState(false);
  const [notice, setNotice] = useState<{ text: string; tone: "good" | "bad" } | null>(null);
  const notify = useCallback<Notify>((text, tone = "bad") => setNotice({ text, tone }), []);
  const [loaded, setLoaded] = useState(false);
  // The tour runs over the live interface on the first launch, and again whenever it is asked for.
  const [tour, setTour] = useState(false);
  const [scopeSlot, setScopeSlot] = useState<HTMLElement | null>(null);
  const [accessRequest, setAccessRequest] = useState<{ path: string; name?: string; projectId?: string } | null>(null);

  const [profile, setProfile] = useState<Profile | null>(null);
  const [models, setModels] = useState<Model[]>([]);
  useNotifications(notify);
  const runtime = useRuntimeStatus();
  const runtimeReady = runtime.status.state === "ready";

  const project = projects.find((item) => item.id === projectId) ?? null;
  const assistant = isWorkScreen(screen) ? assistantAtWork : assistantElsewhere;
  const toggleAssistant = useCallback(() => {
    (isWorkScreen(screen) ? setAssistantAtWork : setAssistantElsewhere)((open) => !open);
  }, [screen]);

  // A request for the assistant from a screen opens the panel there, where the request waits in its box.
  useEffect(() => onAskAssistant(() => (isWorkScreen(screen) ? setAssistantAtWork : setAssistantElsewhere)(true), false), [screen]);

  // The window's own title, which is what computer use and assistive technology find it by.
  const title = windowTitle(titles[destination], project?.name ?? null);
  useEffect(() => {
    document.title = title;
    void window.workbenchDesktop?.setTitle?.(title);
  }, [title]);

  const syncProjects = useCallback(async () => {
    const [list, active] = await Promise.all([desktop.projects.list(), desktop.projects.getActive().catch(() => null)]);
    setProjects(list);
    // A project that is gone, removed here or elsewhere, gives way to the runtime's active one.
    setProjectId((current) => (current && list.some((item) => item.id === current) ? current : (active?.id ?? list[0]?.id ?? null)));
    await Promise.all([desktop.catalog.settings().then(setProfile), desktop.catalog.listModels().then(setModels)]);
  }, []);

  // Loads once the runtime answers, and again each time it comes back.
  useEffect(() => {
    if (!runtimeReady) return;
    syncProjects()
      .then(() => setNotice((shown) => (shown?.tone === "good" ? shown : null)))
      .catch((error: unknown) => notify(t("The app's runtime is not answering: {reason}", { reason: messageOf(error) })))
      .finally(() => setLoaded(true));
  }, [runtimeReady, syncProjects]);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      localStorage.setItem("workbench-theme", theme);
    } catch {
      // Only remembers the choice.
    }
    syncWindowControls("--stage");
  }, [theme]);

  useEffect(() => {
    if (/Mac/.test(navigator.platform)) document.documentElement.dataset.platform = "darwin";
  }, []);

  const go = useCallback((next: Screen) => {
    if (next === "Studio") {
      selectView("study");
      storeChoice("studio", "study");
    }
    setScreen(next);
    rememberScreen(next);
  }, []);

  const navigate = useCallback(
    (page: Destination) => {
      if (Object.hasOwn(subLabels, page)) {
        selectView(page as Subview);
        storeChoice("studio", page);
        setScreen("Studio");
        rememberScreen("Studio");
      } else go(page as Screen);
    },
    [go],
  );
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.isComposing || event.keyCode === 229 || event.defaultPrevented) return;
      const jump = uxShortcut(event);
      if (jump && !settings && !palette && !accessRequest) {
        event.preventDefault();
        navigate(jump);
        return;
      }
      const command = event.metaKey || event.ctrlKey;
      if (command && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setPalette((open) => !open);
      } else if (command && event.key === ",") {
        event.preventDefault();
        setSettings((open) => !open);
      } else if (command && event.key.toLowerCase() === "j") {
        event.preventDefault();
        toggleAssistant();
      } else if (command && /^[1-9]$/.test(event.key)) {
        event.preventDefault();
        go(SCREENS[Number(event.key) - 1]);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [go, toggleAssistant, navigate, settings, palette, accessRequest]);

  // Closing the window (outside macOS, where that quits) asks first while something still works, since quitting stops it.
  useEffect(() => window.workbenchDesktop?.onCloseRequested?.(() => void confirmQuit()), []);

  // A file the interface saves goes to the Downloads folder, which nothing in the window shows.
  useEffect(
    () =>
      window.workbenchDesktop?.onDownloaded?.(({ name, saved }) => {
        if (saved) notify(t("Saved in Downloads: {name}", { name }), "good");
        else notify(t("Could not save {name}", { name }));
      }),
    [notify],
  );

  // A notification about a task opens Tasks, and one about a run or a queue its project's experiments.
  useEffect(
    () =>
      window.workbenchDesktop?.onOpenThread?.((opened) => {
        if (opened.threadId || !opened.projectId) return go("Tasks");
        const { projectId: project, experimentId } = opened;
        // One of a project that was removed from the app since has nothing left to open.
        if (!projects.some((item) => item.id === project)) return;
        void chooseProject(project).then(() => {
          if (experimentId) desktop.research.open(project, { kind: "experiment", experimentId });
          go("Experiments");
        });
      }),
    [go, projects],
  );

  async function addProject() {
    try {
      const folder = await chooseFolder();
      if (folder) setAccessRequest({ path: folder });
    } catch (error) {
      notify(messageOf(error));
    }
  }

  // Offered on the tour's last step, on an empty Home and in the commands.
  const openExample = useCallback(async () => {
    try {
      const example = await desktop.projects.openExample(document.documentElement.lang);
      setProjects(await desktop.projects.list());
      setProjectId(example.id);
      go("Home");
    } catch (error) {
      notify(messageOf(error));
    }
  }, [go, notify]);
  useEffect(() => onExampleStudy(() => void openExample()), [openExample]);

  async function allowAccess(request: { path: string; projectId?: string }) {
    const allowed = request.projectId
      ? await desktop.projects.setAccess(request.projectId, true)
      : await desktop.projects.create({ path: request.path, grant: true });
    await syncProjects();
    await chooseProject(allowed.id);
  }

  async function chooseProject(id: string) {
    setProjectId(id);
    try {
      await desktop.projects.setActive(id);
    } catch (error) {
      notify(messageOf(error));
    }
  }

  const commands = useMemo<PaletteCommand[]>(
    () => [
      {
        id: "assistant",
        group: t("Actions"),
        label: assistant ? t("Hide the research assistant") : t("Show the research assistant"),
        hint: shortcut("⌘J"),
        run: toggleAssistant,
      },
      ...projects
        .filter((item) => item.id !== projectId)
        .map((item) => ({
          id: `project-${item.id}`,
          group: t("Actions"),
          label: t("Switch to {project}", { project: item.name }),
          run: () => void chooseProject(item.id),
        })),
      { id: "add-project", group: t("Actions"), label: t("Add a project folder"), run: () => void addProject() },
      { id: "example", group: t("Actions"), label: t("Open the example study"), run: openExampleStudy },
      { id: "settings", group: t("Actions"), label: t("Open Settings"), hint: shortcut("⌘,"), run: () => setSettings(true) },
      {
        id: "theme",
        group: t("Actions"),
        label: theme === "dark" ? t("Use the light theme") : t("Use the dark theme"),
        run: () => setTheme(theme === "dark" ? "light" : "dark"),
      },
      { id: "tour", group: t("Actions"), label: t("Take the tour"), run: () => setTour(true) },
      ...(runtime.restart ? [{ id: "restart-runtime", group: t("Actions"), label: t("Restart the app's runtime"), run: () => void runtime.restart?.() }] : []),
      // Every page once, under its area as in the rail, with the shortcut that opens it.
      ...areas.flatMap((area, index) =>
        area.pages.map((page: Destination, place) => {
          const digit = SCREENS.findIndex((item) => item === page) + 1;
          return {
            id: `go-${page}`,
            group: groupNames[area.id],
            label: titles[page],
            words: t("Go to {screen}", { screen: titles[page] }),
            hint: digit > 0 && digit < 10 ? shortcut(`⌘${digit}`) : place === 0 ? shortcut(`⌘⌥${index + 1}`) : "",
            run: () => navigate(page),
          };
        }),
      ),
      ...(["comfortable", "standard", "compact"] as const).map((mode) => ({
        id: "density-" + mode,
        group: t("Display density"),
        label: { compact: t("Compact"), standard: t("Standard"), comfortable: t("Comfortable") }[mode],
        run: () => setDensity(mode),
      })),
    ],
    // The commands close over the latest state each time they are rebuilt.
    [assistant, navigate, projectId, projects, runtime.restart, theme, toggleAssistant],
  );

  let body: ReactNode;
  if (!loaded) {
    body = null;
  } else if (!project) {
    body = (
      <Empty
        mark={theme === "dark" ? darkMark : lightMark}
        title={t("Choose a project")}
        action={
          <div className="flex flex-wrap justify-center gap-2">
            <Button onClick={() => void addProject()}>{t("Add a project folder")}</Button>
            <Button variant="outline" onClick={openExampleStudy}>{t("Open the example study")}</Button>
          </div>
        }
      >
        {t("Research records live in a project's own folder, as plain files you can keep.")}
      </Empty>
    );
  } else if (!project.access) {
    body = (
      <Empty
        title={t("Allow access to {project}", { project: project.name })}
        action={
          <Button onClick={() => setAccessRequest({ path: project.path, name: project.name, projectId: project.id })}>
            {t("Review access")}
          </Button>
        }
      >
        {t("The app reads and writes this folder only after you allow it.")}
      </Empty>
    );
  } else {
    body = (
      <ScreenSwitch
        destination={destination}
        navigate={navigate}
        key={project.id}
        project={project}
        screen={screen}
        scopeSlot={scopeSlot}
        assistant={assistant}
        onDismissAssistant={toggleAssistant}
        go={go}
        notify={notify}
        onOpenSettings={() => setSettings(true)}
      />
    );
  }

  const touring = loaded && (tour || Boolean(profile && !profile.onboardedAt));
  async function finishTour() {
    setTour(false);
    if (profile && !profile.onboardedAt) {
      try {
        setProfile(await desktop.admin.updateSettings({ onboardedAt: new Date().toISOString() }));
      } catch (error) {
        notify(messageOf(error));
      }
    }
  }

  return (
    <div className="fixed inset-0 flex min-w-0 overflow-hidden app-frame" data-collapsed={collapsed}>
      <nav
        className="flex w-(--rail-width) flex-none flex-col gap-px overflow-y-auto border-r border-border bg-panel px-2 pb-2 max-[1080px]:w-[72px]"
        aria-label={t("Screens")}
        data-tour="rail"
      >
        <div className="brand-header [--app-region:drag]">
          <img alt="" src={theme === "dark" ? nocturne : vellum} width="32" height="32" draggable={false} />
          <span className="max-[1080px]:sr-only">
            Eisoptric <span>Workbench</span>
          </span>
        </div>
        {areas.map((group) => {
          const active = currentGroup.id === group.id;
          const item = group.pages[0];
          return (
            <div key={group.id} className="area-set">
              {named(
                groupNames[group.id],
                <button type="button" className={RAIL_ITEM} aria-label={groupNames[group.id]} data-tour={`rail-${item}`} aria-current={active ? "true" : undefined} onClick={() => navigate(item)}>
                  {SCREEN_ICONS[group.icon]}
                  <span className="max-[1080px]:sr-only">{groupNames[group.id]}</span>
                </button>,
              )}
              {active && (
                <div className="area-links">
                  {group.pages.map((page) => (
                    <button
                      key={page}
                      type="button"
                      data-tour={placeOf(page)}
                      aria-current={destination === page ? "page" : undefined}
                      onClick={() => navigate(page)}
                    >
                      {titles[page]}
                    </button>
                  ))}
                </div>
              )}
            </div>
          );
        })}
        <div className="flex-1" />
        {named(
          t("Settings"),
          <button type="button" className={RAIL_ITEM} aria-label={t("Settings")} data-tour="settings" aria-keyshortcuts="Meta+," onClick={() => setSettings(true)}>
            <GearIcon />
            <span className="max-[1080px]:sr-only">{t("Settings")}</span>
          </button>,
        )}
      </nav>
      <div className="relative flex min-h-0 min-w-0 flex-1 flex-col bg-stage">
        <header className="flex h-(--bar-height) flex-none items-center gap-0.5 border-b border-border pr-[calc(10px+var(--window-buttons))] pl-2.5 [--app-region:drag] max-[1080px]:pl-[15px] [&_button]:[--app-region:no-drag]">
          <button
            type="button"
            className="bar-icon rail-toggle"
            title={t("Collapse navigation")}
            aria-label={t("Collapse navigation")}
            aria-pressed={collapsed}
            onClick={() => collapse(!collapsed)}
          >
            <RailIcon />
          </button>
          {/* The project's name, as wide as it needs up to a limit; the list says where each project is, with adding one set apart. */}
          <div data-tour="project" className="max-w-56 min-w-0 flex-none">
            <Choice
              ariaLabel={t("Project")}
              placeholder={t("No project")}
              value={projectId ?? ""}
              triggerClassName={classes(BAR_CHOICE, "font-semibold")}
              options={[
                ...projects.map((item) => ({ value: item.id, label: item.name, hint: homeShortened(item.path) })),
                { value: "+", label: t("Add a project folder…"), separated: true },
              ]}
              onChange={(value) => void (value === "+" ? addProject() : chooseProject(value))}
            />
          </div>
          {/* The research question, drawn here by the provider that knows the project's questions. */}
          <div ref={setScopeSlot} className="flex min-w-0 flex-1 items-center" />
          <button
            className="bar-icon"
            type="button"
            title={theme === "dark" ? t("Use the light theme") : t("Use the dark theme")}
            aria-label={theme === "dark" ? t("Use the light theme") : t("Use the dark theme")}
            onClick={() => setTheme(theme === "dark" ? "light" : "dark")}
          >
            {theme === "dark" ? <SunIcon /> : <MoonIcon />}
          </button>
          <Button variant="ghost" data-tour="commands" className="font-normal text-muted-foreground" aria-keyshortcuts="Meta+K" onClick={() => setPalette(true)}>
            {t("Commands")}{" "}
            <span className="rounded border border-border px-1 font-mono text-xs text-muted-foreground max-[760px]:hidden">
              {shortcut("⌘K")}
            </span>
          </Button>
          <Button
            variant={assistant ? "soft" : "ghost"}
            data-tour="assistant"
            aria-pressed={assistant}
            aria-keyshortcuts="Meta+J"
            onClick={toggleAssistant}
          >
            <AssistantIcon /> {t("Assistant")}
          </Button>
        </header>
        {notice ? (
          <Notice tone={notice.tone} role={notice.tone === "good" ? "status" : "alert"} className="m-2 flex items-start justify-between gap-3">
            <span className="py-[5px] whitespace-pre-line">{notice.text}</span>
            <Button variant="ghost" size="small" onClick={() => setNotice(null)}>
              {t("Dismiss")}
            </Button>
          </Notice>
        ) : null}
        <div className="sr-only" role="status">
          {statusText({ screen, project: project?.name ?? null, runtime: runtimeReady ? "ready" : "not answering" }, t)}
        </div>
        <main className="flex min-h-0 flex-1 flex-col" aria-label={titles[destination]}>
          {/* The area's pages when the rail shows only icons, after the area's name unless one of them carries it. */}
          <div className="area-mobile">
            {currentGroup.pages.some((page) => titles[page] === groupNames[currentGroup.id]) ? null : <span>{groupNames[currentGroup.id]}</span>}
            {currentGroup.pages.map((page) => (
              <button key={page} type="button" data-tour={placeOf(page)} aria-current={destination === page ? "page" : undefined} onClick={() => navigate(page)}>
                {titles[page]}
              </button>
            ))}
          </div>
          {body}
        </main>
        <RuntimeGate status={runtime.status} restart={runtime.restart} />
      </div>
      <Guide go={go} />
      {palette ? <CommandPalette commands={commands} onClose={() => setPalette(false)} /> : null}
      {accessRequest ? (
        <AccessDialog
          path={accessRequest.path}
          name={accessRequest.name}
          onClose={() => setAccessRequest(null)}
          onAllow={() => allowAccess(accessRequest)}
        />
      ) : null}
      {settings ? (
        <SettingsHost
          projects={projects}
          theme={theme}
          onSetTheme={setTheme}
          density={density}
          onSetDensity={setDensity}
          onClose={() => setSettings(false)}
          onProfile={setProfile}
          onProjectRemoved={() => {
            setSettings(false);
            void syncProjects();
          }}
          notify={notify}
        />
      ) : null}
      {touring ? (
        // Out of sight, not gone, under what its last step opens: it picks up where it was when that closes.
        <div hidden={settings || Boolean(accessRequest)}>
          <Tour
            covered={settings || Boolean(accessRequest)}
            steps={tour ? undefined : FIRST_LAUNCH}
            project={project?.access ? project : null}
            models={models}
            go={go}
            onAddProject={addProject}
            onOpenSettings={() => setSettings(true)}
            onFinish={finishTour}
          />
        </div>
      ) : null}
    </div>
  );
}

/** How long the runtime is given to say what still works before the window closes without asking. */
const ACTIVITY_WAIT = 1500;

/** Quits, after asking when the runtime says something still works; a runtime that does not answer has nothing to stop. */
async function confirmQuit(): Promise<void> {
  const waited = new Promise<null>((resolve) => setTimeout(() => resolve(null), ACTIVITY_WAIT));
  const activity = await Promise.race([desktop.admin.activity().catch(() => null), waited]);
  const question = activity ? quitQuestion(activity, t) : null;
  if (question === null || (await askToConfirm(question))) await window.workbenchDesktop?.quit?.();
}
