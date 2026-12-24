import {onModelsChanged} from "../../application/model-changes.js";
import {useStudy} from "../shell/StudyContext.js";
import { useCallback, useEffect, useRef, useState } from "react";
import { onAskAssistant } from "../../application/assistant-requests.js";
import { desktop } from "../../application/desktop.js";
import { when, whenFull } from "../../application/when.js";
import { chatName, errorContext, MANUAL_REQUESTS, REVIEW_REQUESTS, sampleContext, SECOND_OPINION, selectionContext, titleFromMessage, unnamed } from "../../domain/assistant.js";
import { assistantRole, assistantRunMode, CHAT_MODES, chatModeOf } from "../../domain/chat-mode.js";
import { browserHost, type Agent, type ChatMode, type ContextItem, type Conversation, type Model } from "../../domain/model.js";
import { helpRequests, workbenchState, type Screen } from "../../domain/workbench.js";
import { hiddenContext, shownInput } from "../../domain/slash.js";
import { askToConfirm } from "../../infrastructure/confirm.js";
import { t } from "../../domain/i18n.js";
import type { ScreenProps } from "../shell/ScreenSwitch.js";
import { CHOSEN_ROW, classes } from "../ui/base/classes.js";
import { Button } from "../ui/base/Button.js";
import { Choice } from "../ui/base/Field.js";
import { Input } from "../ui/base/Input.js";
import { AttachMark, ChevronMark, CloseMark, PencilMark, PlusMark } from "../ui/Icons.js";
import { Empty, messageOf } from "../ui/Parts.js";
import { useFollow } from "../ui/useFollow.js";
import type { WorkspaceFocus } from "../workspace/Workspace.js";
import { InstructionsNotice } from "../InstructionFiles.js";
import { TrashIcon } from "../ProjectAccess.js";
import { FilePath } from "../RunChanges.js";
import { useAgentBrowser } from "./AgentBrowser.js";
import { CONVERSATION, MessageBox, GO_ON, Turn, TURNS } from "./Turn.js";
import { useConversation } from "./useConversation.js";

type Attachment = "file" | "selection" | "error" | "sample";

/** Where the chat a project last had open is remembered, in this browser only: losing it only opens the newest chat. */
const LAST_CHAT = "workbench.assistant.chat.";

function lastChat(projectId: string): string | null {
  try {
    return window.localStorage.getItem(LAST_CHAT + projectId);
  } catch {
    return null;
  }
}

function rememberChat(projectId: string, threadId: string) {
  try {
    window.localStorage.setItem(LAST_CHAT + projectId, threadId);
  } catch {
    // Nothing to keep it in; the newest chat opens next time.
  }
}

/** The mode beside the assistant's name, and the model in the message box: words until they are pointed at. */
const QUIET_SELECT = "h-7 w-auto max-w-full gap-1 border-transparent bg-transparent pr-1.5 pl-2 text-xs text-muted-foreground hover:bg-muted hover:text-foreground";
/** Something that goes along with a message, in one line, cut short when it is too long. */
const CHIP = "h-6 max-w-full min-w-0 justify-start gap-1 rounded-sm px-1.5 text-2xs font-normal";
/** Something to ask with one press: a line of its own in an empty chat, and a small outline above the message box after that. */
const REQUEST = "h-auto max-w-full text-left font-normal whitespace-normal text-muted-foreground enabled:hover:text-foreground";
const REQUEST_LINE = "-ml-[9px] min-h-7 border-transparent px-2 py-1 text-sm";
const REQUEST_PILL = "min-h-6 border-border px-2 py-0.5";

/** The assistant beside the work. What it may do follows the mode chosen here, for this chat, and it says so. */
export function AssistantPanel(props: ScreenProps & { screen: Screen; focus: WorkspaceFocus | null; onOpenSettings: () => void }) {
  const {scope,destination}=useStudy();
  const { project, screen, focus, notify } = props;
  const [agent, setAgent] = useState<Agent | null>(null);
  const [models, setModels] = useState<Model[]>([]);
  const [threadId, setThreadId] = useState<string | null>(null);
  // The project's chats, and whether their list is showing in place of the conversation.
  const [chats, setChats] = useState<Conversation[]>([]);
  const [listing, setListing] = useState(false);
  const [renaming, setRenaming] = useState<{ id: string; title: string } | null>(null);
  const [mode, setMode] = useState<ChatMode>("manual");
  const [ready, setReady] = useState(false);
  const [sending, setSending] = useState(false);
  const [text, setText] = useState("");
  // A sample or error output goes along only when asked: what is sent to a model should be a choice. In review, the sample
  // under review is the point.
  const [off, setOff] = useState<Set<Attachment>>(new Set(["error", "sample"]));
  // Other project files the person picked, by path.
  const [extraFiles, setExtraFiles] = useState<string[]>([]);
  const [picking, setPicking] = useState(false);
  // The assistant's browser shows in the Workspace; while it is open, the panel says so and leads there.
  const browser = useAgentBrowser();
  const browsing = Boolean(browser.state?.open);
  const [fileQuery, setFileQuery] = useState("");
  const [found, setFound] = useState<string[]>([]);
  const reviewing = Boolean(focus?.sample && !focus.file);
  const box = useRef<HTMLTextAreaElement>(null);
  const log = useFollow<HTMLDivElement>(threadId);
  const conversation = useConversation(agent?.id ?? null, threadId, notify);

  // Another screen may put a request in the box: the person reads it, changes it if they like, and sends it.
  useEffect(
    () =>
      onAskAssistant((prompt) => {
        setText(current=>current.trim()?current+"\n\n"+prompt:prompt);
        window.requestAnimationFrame(() => box.current?.focus());
      }),
    [],
  );

  /** Opens a chat in the panel and remembers it for the project; with none, a new chat that is made by its first message. */
  const open = useCallback(
    (chat: Conversation | null) => {
      setThreadId(chat?.id ?? null);
      setMode(chatModeOf(chat));
      setListing(false);
      setRenaming(null);
      if (chat) rememberChat(project.id, chat.id);
    },
    [project.id],
  );

  const load = useCallback(async () => {
    try {
      const found = await desktop.assistant.agent();
      setAgent(found.agent);
      setModels(found.models);
      if (found.agent) {
        // The chat this project had open last, else its most recently used, else a new one, made when it is first used.
        const list = await desktop.assistant.chats(found.agent, project.id);
        const remembered = lastChat(project.id);
        setChats(list);
        open(list.find((chat) => chat.id === remembered) ?? list[0] ?? null);
      }
    } catch (error) {
      notify(messageOf(error));
    } finally {
      setReady(true);
    }
  }, [notify, open, project.id]);

  /** The chats again, for the list: their order follows what was used last. */
  const refreshChats = useCallback(async () => {
    if (!agent) return;
    try {
      setChats(await desktop.assistant.chats(agent, project.id));
    } catch (error) {
      notify(messageOf(error));
    }
  }, [agent, notify, project.id]);

  const current = chats.find((chat) => chat.id === threadId);

  /** Names a chat, keeping the list in step. */
  const name = useCallback(async (chatId: string, title: string) => {
    const trimmed = title.trim();
    if (!trimmed) return;
    try {
      const renamed = await desktop.assistant.renameChat(chatId, trimmed);
      setChats((list) => list.map((chat) => (chat.id === chatId ? { ...chat, title: renamed.title } : chat)));
    } catch (error) {
      notify(messageOf(error));
    }
  }, [notify]);

  // A chat that still has the name it was made with takes one from its first message, including one from before chats had
  // names.
  // Only this chat's own first turn: right after a switch, the turns of the chat before are still in hand for a moment.
  const firstRun = conversation.runs[0];
  const firstInput = firstRun?.threadId === threadId ? firstRun.input : undefined;
  useEffect(() => {
    if (!current || !unnamed(current.title) || !firstInput) return;
    const title = titleFromMessage(shownInput(firstInput));
    if (title) void name(current.id, title);
  }, [current, firstInput, name]);

  /** Starts a new chat. It is made when its first message is sent, so an unused one leaves nothing behind. */
  function startChat() {
    open(null);
    setText("");
    window.requestAnimationFrame(() => box.current?.focus());
  }

  /** Deletes a chat after asking; the panel moves to the most recent one left, or a new one. */
  async function remove(chat: Conversation) {
    if (!agent) return;
    if (chat.id === threadId && conversation.busy) {
      notify(t("The assistant is still answering in this chat. Stop it first."));
      return;
    }
    if (!(await askToConfirm(t("Delete the chat “{name}” and its messages? This cannot be undone.", { name: chatName(chat) })))) return;
    try {
      await desktop.assistant.deleteChat(agent, chat.id);
      const left = chats.filter((item) => item.id !== chat.id);
      setChats(left);
      if (chat.id === threadId) {
        open(left[0] ?? null);
        setListing(left.length > 0);
      }
    } catch (error) {
      notify(messageOf(error));
    }
  }

  useEffect(() => void load(), [load]);
  useEffect(()=>onModelsChanged(()=>void load()),[load]);
  useEffect(() => {
    if (!picking) return undefined;
    let stale = false;
    desktop.projects
      .files(project.id, fileQuery)
      .then((list) => {
        if (!stale) setFound(list.slice(0, 12));
      })
      .catch(() => {});
    return () => {
      stale = true;
    };
  }, [fileQuery, picking, project.id]);

  const available: { id: Attachment; label: string }[] = [
    ...(focus?.file ? [{ id: "file" as const, label: focus.file }] : []),
    ...(focus?.selection ? [{ id: "selection" as const, label: t("Selection, line {line}", { line: focus.selection.line }) }] : []),
    ...(focus?.errorOutput ? [{ id: "error" as const, label: t("Error output") }] : []),
    ...(focus?.sample ? [{ id: "sample" as const, label: focus.sample.sample?.sampleId ?? t("Sample") }] : []),
  ];
  const attached = (id: Attachment) => available.some((item) => item.id === id) && (reviewing && id === "sample" ? !off.has("selection") : !off.has(id));

  /** The message with what is attached, in a block the conversation keeps out of sight. */
  async function withContext(typed: string): Promise<string> {
    let input = typed;
    if(scope.questionId)input+=hiddenContext("selected research question",JSON.stringify({questionId:scope.questionId,view:destination,experimentIds:[...scope.experimentIds].slice(-12),runIds:[...scope.runIds].slice(-12)}));
    const files = [...(attached("file") && focus?.file ? [focus.file] : []), ...extraFiles];
    if (files.length) {
      const items: ContextItem[] = files.map((path) => ({ kind: "file", path, label: path }));
      const expanded = await desktop.projects.expandContext(project.id, items);
      if (expanded.text) input += `\n\n<workbench_context sources="${expanded.sources.join("; ").replace(/"/g, "'")}">\n<attached_context>\n${expanded.text}\n</attached_context>\n</workbench_context>`;
    }
    if (attached("selection") && focus?.selection && focus.file) input += selectionContext(focus.file, focus.selection.line, focus.selection.text);
    if (attached("error") && focus?.errorOutput) input += errorContext(focus.errorOutput);
    if (attached("sample") && focus?.sample) input += sampleContext(focus.sample);
    input += hiddenContext("the screen you are on", workbenchState({ screen, project: project.name, chatMode: mode, file: focus?.file, run: focus?.run, sampleId: focus?.sample?.sample?.sampleId }));
    return input;
  }

  async function ask(typed: string, also?: string) {
    if (!typed.trim() || sending || conversation.busy || !agent) return;
    setSending(true);
    try {
      // A new chat is made now, named by this message and set to the mode chosen for it.
      let into: string | undefined;
      if (!threadId) {
        let chat = await desktop.assistant.newChat(agent, project.id, titleFromMessage(typed));
        if (chatModeOf(chat) !== mode) chat = await desktop.catalog.setChatMode(chat.id, mode);
        setChats((list) => [chat, ...list]);
        setThreadId(chat.id);
        rememberChat(project.id, chat.id);
        into = chat.id;
      }
      if (await conversation.send((await withContext(typed.trim())) + (also ?? ""), assistantRunMode(mode), into)) {
        setText((draft) => draft === typed ? "" : draft);
      }
    } catch (error) {
      notify(messageOf(error));
    } finally {
      setSending(false);
    }
  }

  /** Has a new chat, which can only read, check an answer against the records, and shows it. */
  async function secondOpinion(answer: string) {
    if (sending || !agent) return;
    setSending(true);
    try {
      const title = t("Second opinion: {title}", { title: current ? chatName(current) : project.name });
      const chat = await desktop.catalog.setChatMode((await desktop.assistant.newChat(agent, project.id, title)).id, "manual");
      setChats((list) => [chat, ...list]);
      open(chat);
      await conversation.send(SECOND_OPINION + hiddenContext("the answer to check", answer), assistantRunMode("manual"), chat.id);
    } catch (error) {
      notify(messageOf(error));
    } finally {
      setSending(false);
    }
  }

  async function chooseMode(next: ChatMode) {
    // A chat not made yet takes its mode when it is.
    if (!threadId) {
      setMode(next);
      return;
    }
    try {
      setMode(chatModeOf(await desktop.catalog.setChatMode(threadId, next)));
    } catch (error) {
      notify(messageOf(error));
    } finally {
      setSending(false);
    }
  }

  async function chooseModel(modelId: string) {
    if (!agent) return;
    try {
      await desktop.assistant.chooseModel(agent, modelId);
      const found = await desktop.assistant.agent();
      setAgent(found.agent);
      setModels(found.models);
    } catch (error) {
      notify(messageOf(error));
    }
  }

  if (ready && !agent) {
    return (
      <div className="flex min-h-0 flex-1 flex-col bg-panel">
        <Empty title={t("Connect a model")} action={<Button onClick={props.onOpenSettings}>{t("Open Settings")}</Button>}>
          {t("The assistant needs a model. Code and experiments work without one.")}
        </Empty>
      </div>
    );
  }

  const question = scope.questionId ? scope.questions[0]?.title : undefined;
  const provider = models.find((model) => model.id === agent?.modelConnectionId)?.provider;
  const waiting = sending || conversation.busy;
  // What can be asked about the file or the sample at hand. About the app itself too, but only until a chat has begun.
  const atHand = !focus || mode !== "manual" ? [] : reviewing ? REVIEW_REQUESTS : MANUAL_REQUESTS;
  const begun = conversation.runs.length > 0;
  const offered = waiting ? [] : atHand;

  /** Puts the file picker away and goes back to the message. */
  function closePicker() {
    setPicking(false);
    setFileQuery("");
    box.current?.focus();
  }

  /** Asks one of the ready questions. */
  function request(item: { label: string; prompt: string }) {
    void ask(item.prompt, item.label === t("Explain the error") && focus?.errorOutput && !attached("error") ? errorContext(focus.errorOutput) : undefined);
    box.current?.focus();
  }

  /** The ready questions, and the one about the selected code, which is put in the box to be read first. */
  const requests = (items: { label: string; prompt: string }[], className: string) => (
    <>
      {focus?.selection ? (
        <Button variant="outline" size="small" className={classes(REQUEST, className)} onClick={() => setText((old) => (old.trim() ? old + "\n\n" : "") + t("Check the selected code and propose a reproducible experiment."))}>
          {t("Review selection")}
        </Button>
      ) : null}
      {items.map((item) => (
        <Button variant="outline" size="small" key={item.label} className={classes(REQUEST, className)} disabled={waiting} onClick={() => request(item)}>
          {item.label}
        </Button>
      ))}
    </>
  );

  return (
    <div className="@container flex min-h-0 flex-1 flex-col bg-panel">
      <div className="flex h-10 flex-none items-center gap-0.5 border-b border-border pr-2 pl-2.5">
        <button
          type="button"
          className="flex h-7 min-w-0 cursor-pointer items-center gap-1 rounded-md px-1.5 text-left text-sm hover:bg-muted"
          aria-expanded={listing}
          aria-label={t("Chats in this project")}
          title={current ? `${t("Research assistant")} · ${chatName(current)}` : t("Research assistant")}
          onClick={() => {
            if (!listing) void refreshChats();
            setListing((showing) => !showing);
            setRenaming(null);
          }}
        >
          <strong className="truncate">{current ? chatName(current) : t("New chat")}</strong>
          <ChevronMark className={classes("size-3.5 flex-none text-muted-foreground transition-transform", listing ? "-rotate-90" : "rotate-90")} />
        </button>
        <Button variant="ghost" size="icon-small" className="text-muted-foreground" aria-label={t("New chat")} title={t("New chat")} onClick={startChat}>
          <PlusMark />
        </Button>
        <div className="ml-auto flex-none" data-tour="assistant-mode">
          <Choice ariaLabel={t("How much the assistant may do in this chat")} triggerClassName={classes(QUIET_SELECT, "font-medium")} value={mode} options={CHAT_MODES.map((item) => ({ value: item.id, label: item.label, hint: item.hint }))} onChange={(next) => void chooseMode(next as ChatMode)} />
        </div>
      </div>
      {browsing && props.screen !== "Workspace" ? (
        <button type="button" className="flex h-8 flex-none cursor-pointer items-center gap-2 border-b border-border px-4 text-left text-xs text-muted-foreground hover:bg-muted hover:text-foreground" title={browserHost(browser.frame?.url ?? browser.state?.url) || undefined} onClick={() => props.go("Workspace")}>
          <span className="size-1.5 flex-none animate-pulse rounded-full bg-info" aria-hidden="true" />
          <span className="truncate">{t("Browsing · watch in Workspace")}</span>
        </button>
      ) : null}
      <InstructionsNotice projectId={props.project.id} onError={props.notify} />

      {listing ? (
        <div className="flex min-h-0 flex-1 flex-col gap-px overflow-auto p-2" role="list" aria-label={t("Chats in this project")}>
          {chats.map((chat) => (
            <div key={chat.id} role="listitem" className={classes("group flex min-h-11 flex-none items-center gap-0.5 rounded-sm pr-1.5", chat.id === threadId ? CHOSEN_ROW : "hover:bg-muted")}>
              {renaming?.id === chat.id ? (
                <Input
                  aria-label={t("Name of the chat")}
                  autoFocus
                  className="ml-1.5 flex-1"
                  value={renaming.title}
                  onChange={(event) => setRenaming({ id: chat.id, title: event.target.value })}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                      event.preventDefault();
                      void name(chat.id, renaming.title);
                      setRenaming(null);
                    }
                    if (event.key === "Escape") {
                      event.preventDefault();
                      setRenaming(null);
                    }
                  }}
                  onBlur={() => setRenaming(null)}
                />
              ) : (
                <button type="button" className="flex min-w-0 flex-1 cursor-pointer flex-col items-start self-stretch rounded-sm px-2 py-1 text-left focus-visible:-outline-offset-2" aria-current={chat.id === threadId ? "true" : undefined} onClick={() => open(chat)}>
                  <span className={classes("w-full truncate text-sm", chat.id === threadId && "font-medium")}>{chatName(chat)}</span>
                  <span className="text-xs text-muted-foreground tabular-nums" title={whenFull(chat.updatedAt)}>{when(chat.updatedAt)}</span>
                </button>
              )}
              {renaming?.id === chat.id ? null : (
                <div className="hidden flex-none gap-0.5 group-focus-within:flex group-hover:flex">
                  <Button variant="ghost" size="icon-small" className="text-muted-foreground enabled:hover:text-foreground" aria-label={t("Rename {name}", { name: chatName(chat) })} title={t("Rename")} onClick={() => setRenaming({ id: chat.id, title: unnamed(chat.title) ? "" : chat.title })}>
                    <PencilMark />
                  </Button>
                  <Button variant="ghost" size="icon-small" className="text-muted-foreground enabled:hover:text-destructive" aria-label={t("Delete {name}", { name: chatName(chat) })} title={t("Delete")} onClick={() => void remove(chat)}>
                    <TrashIcon />
                  </Button>
                </div>
              )}
            </div>
          ))}
          <p className="px-2 pt-2 text-xs text-muted-foreground">{t("Each chat keeps its own messages and mode. Tasks are listed apart, on Tasks.")}</p>
        </div>
      ) : null}
      <div className={classes("min-h-0 flex-1 overflow-x-hidden overflow-y-auto", listing && "hidden")} ref={log} role="log" aria-label={t("Conversation with the research assistant")}>
        <div className={classes(TURNS, "px-4 pt-4 pb-6")}>
          {conversation.runs.map((run) => (
            <Turn key={run.id} run={run} projectId={project.id} onComment={(comment) => void ask(comment)} onSecondOpinion={(answer) => void secondOpinion(answer)} onGoOn={run === conversation.latest && !conversation.busy ? () => void ask(GO_ON) : undefined} />
          ))}
          {ready && !begun ? (
            // A chat that is opened has no turns either until they are read: what is said to an empty one waits for that.
            <div className={classes(CONVERSATION, "mt-auto flex flex-col items-start gap-0.5", threadId && "animate-[scrim-in_.2s_.5s_ease-out_both]")}>
              <p className="page-lead mb-3 max-w-[19rem] text-balance">{t("Ask about your work, or how to do something in the app.")}</p>
              {requests([...atHand, ...helpRequests(t)], REQUEST_LINE)}
            </div>
          ) : null}
        </div>
      </div>

      {/* What scrolls under the message box fades out before it, clear of the scroll bar. */}
      <div className="relative flex-none px-4 pb-3 before:pointer-events-none before:absolute before:right-3 before:bottom-full before:left-0 before:h-5 before:bg-linear-to-t before:from-panel before:to-transparent">
        <div className={classes(CONVERSATION, "flex flex-col gap-2")}>
          {begun && (offered.length || focus?.selection) ? <div className="flex flex-wrap gap-1.5">{requests(offered, REQUEST_PILL)}</div> : null}
          <MessageBox
            box={box}
            label={t("Message to the assistant")}
            placeholder={t("Message the assistant")}
            value={text}
            onChange={setText}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing && event.keyCode !== 229) {
                event.preventDefault();
                void ask(text);
              }
            }}
            ready={!sending && Boolean(text.trim())}
            onSend={() => void ask(text)}
            onStop={conversation.busy && conversation.latest ? () => void conversation.stop(conversation.latest!) : undefined}
            tools={
              <>
                <Button variant="ghost" size="icon-small" className={classes("text-muted-foreground enabled:hover:text-foreground", picking && "bg-muted text-foreground")} aria-label={t("Attach a file")} title={t("Attach a file")} aria-pressed={picking} onClick={() => setPicking((open) => !open)}>
                  <AttachMark />
                </Button>
                <div className="max-w-[190px] min-w-0" title={models.find((model) => model.id === agent?.modelConnectionId)?.name}>
                  <Choice ariaLabel={t("Model")} triggerClassName={QUIET_SELECT} value={agent?.modelConnectionId ?? ""} options={models.map((model) => ({ value: model.id, label: model.name }))} onChange={(next) => void chooseModel(next)} />
                </div>
              </>
            }
          >
            {picking ? (
              <div className="flex flex-col border-b border-border p-1">
                <Input
                  aria-label={t("Find a file to attach")}
                  autoFocus
                  className="border-transparent bg-transparent px-2 focus-visible:border-transparent focus-visible:ring-0"
                  value={fileQuery}
                  placeholder={t("Type part of a path")}
                  onChange={(event) => setFileQuery(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key !== "Escape") return;
                    // Only the picker: in a narrow window the same key would put the whole panel away.
                    event.preventDefault();
                    closePicker();
                  }}
                />
                <div className="flex max-h-44 flex-col overflow-auto">
                  {found.filter((path) => !extraFiles.includes(path) && path !== focus?.file).map((path) => (
                    <Button
                      variant="ghost"
                      size="small"
                      key={path}
                      className="h-auto min-h-7 justify-start rounded-sm px-2 py-1 text-left font-mono font-normal break-all whitespace-normal focus-visible:-outline-offset-2"
                      onClick={() => {
                        setExtraFiles((current) => [...current, path]);
                        closePicker();
                      }}
                    >
                      {path}
                    </Button>
                  ))}
                </div>
              </div>
            ) : null}
            {question || available.length || extraFiles.length ? (
              <div className="flex max-h-24 flex-none flex-wrap gap-1 overflow-y-auto px-3 pt-2.5 pb-1" role="group" aria-label={t("What goes with your message")}>
                {question ? (
                  // Not a choice made here, so it cannot be pressed: the question every screen is on goes with every message.
                  <span className="inline-flex h-6 min-w-0 max-w-max flex-[1_1_130px] items-center rounded-sm bg-muted px-1.5 text-2xs text-muted-foreground" title={t("Goes with every message: {title}", { title: question })}>
                    <span className="truncate">{t("Question: {title}", { title: question })}</span>
                  </span>
                ) : null}
                {extraFiles.map((path) => (
                  <Button variant="ghost" size="small" key={`extra-${path}`} aria-pressed="true" className={classes(CHIP, "bg-muted enabled:hover:bg-foreground/12")} title={`${path}\n${t("Goes with your message. Select to leave it out.")}`} onClick={() => setExtraFiles((current) => current.filter((item) => item !== path))}>
                    <FilePath path={path} className="truncate" />
                    <CloseMark className="size-3 text-muted-foreground" />
                  </Button>
                ))}
                {available.map((item) => (
                  <Button
                    variant="ghost"
                    size="small"
                    key={item.id}
                    aria-pressed={attached(item.id)}
                    className={classes(CHIP, attached(item.id) ? "bg-muted enabled:hover:bg-foreground/12" : "border-border text-muted-foreground")}
                    title={`${item.label}\n${attached(item.id) ? t("Goes with your message. Select to leave it out.") : t("Left out. Select to include it.")}`}
                    onClick={() =>
                      setOff((current) => {
                        const next = new Set(current);
                        const key = reviewing && item.id === "sample" ? "selection" : item.id;
                        if (next.has(key)) next.delete(key);
                        else next.add(key);
                        return next;
                      })
                    }
                  >
                    {attached(item.id) ? null : <PlusMark className="size-3" />}
                    {item.id === "file" ? <FilePath path={item.label} className="truncate" /> : <span className={classes("truncate", item.id === "sample" && "font-mono")}>{item.label}</span>}
                    {attached(item.id) ? <CloseMark className="size-3 text-muted-foreground" /> : null}
                  </Button>
                ))}
              </div>
            ) : null}
          </MessageBox>
          <p className="text-xs text-muted-foreground" role="status">{assistantRole(mode, provider)}</p>
        </div>
      </div>
    </div>
  );
}
