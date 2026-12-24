import { useState } from "react";
import { desktop } from "../../application/desktop";
import { removalQuestion, splitCommandLine, type Agent, type Mcp, type Rag } from "../../domain/model";
import { ConfigureMcpModal } from "./ConfigureMcpModal";
import { askToConfirm } from "../../infrastructure/confirm";
import { Button } from "../ui/base/Button.js";
import { classes } from "../ui/base/classes.js";
import { Field } from "../ui/base/Field.js";
import { Input } from "../ui/base/Input.js";
import { Switch } from "../ui/base/Switch.js";
import { Tabs, TabsList, TabsTrigger } from "../ui/base/Tabs.js";
import { Textarea } from "../ui/base/Textarea.js";
import { ChevronMark } from "../ui/Icons.js";
import { CommandText, FormHint, REMOVE, ROW_END, RowActions, RowDescription, RowLabel, RowText, Section, SettingsCard, SettingsRow } from "./Parts";
import { t } from "../../domain/i18n";

/** What each of the app's own tool servers is for. */
const BUILT_IN_SUMMARIES: Record<string, string> = {
  "general-skills": t("Files, commands, web and plans"),
  "computer-use": t("Mouse, keyboard and screen"),
  origin: t("GitHub repositories and pull requests"),
  customizations: t("Rules, skills and plugins"),
  browser: t("A browser agents can drive"),
  research: t("Research records, runs and looking inside models"),
};

export function McpPage(props: {
  agent: Agent | null;
  mcp: Mcp[];
  rag: Rag[];
  onToggle: (patch: Partial<Agent>) => Promise<void>;
  onChanged: () => Promise<void>;
  onError: (message: string) => void;
}) {
  const [url, setUrl] = useState("");
  const [kind, setKind] = useState<"url" | "command">("url");
  const [commandText, setCommandText] = useState("");
  const [commandName, setCommandName] = useState("");
  const [envText, setEnvText] = useState("");
  const [ragUrl, setRagUrl] = useState("");
  const [confirming, setConfirming] = useState<string | null>(null);
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [configuringServer, setConfiguringServer] = useState<Mcp | null>(null);

  async function removeServer(id: string) {
    try {
      const users = (await desktop.catalog.listAgents()).filter((agent) => agent.mcpConnectionIds?.includes(id)).map((agent) => agent.name);
      const name = props.mcp.find((item) => item.id === id)?.name ?? "this server";
      if (users.length && !await askToConfirm(removalQuestion(name, users, "server", null))) return;
      await desktop.admin.deleteMcp(id, users.length > 0);
      setConfirming(null);
      props.onError("");
      await props.onChanged();
    } catch (reason) {
      props.onError(reason instanceof Error ? reason.message : t("Could not remove the MCP server"));
    }
  }

  async function addMcp() {
    let created: Mcp | null = null;
    try {
      created = await desktop.admin.createMcp(url);
      setUrl("");
      await desktop.admin.discoverMcp(created.id);
      props.onError("");
    } catch (reason) {
      props.onError(reason instanceof Error ? reason.message : t("Could not connect MCP"));
    } finally {
      // Added even when connecting it needs a sign-in first: its card then offers Connect, instead of a second server.
      if (created) await props.onChanged();
    }
  }

  /** Lists a remote server's tools again, as after signing in to it in the browser. */
  async function connect(item: Mcp) {
    try {
      await desktop.admin.discoverMcp(item.id);
      props.onError("");
    } catch (reason) {
      props.onError(reason instanceof Error ? reason.message : t("Could not connect MCP"));
    } finally {
      await props.onChanged();
    }
  }

  /** Adds a local server. Nothing runs yet: its card then shows the exact command for the user to allow. */
  async function addLocal() {
    try {
      const [program, ...args] = splitCommandLine(commandText);
      if (!program) throw new Error(t("Type the command that starts the server, for example npx -y @modelcontextprotocol/server-filesystem /path/to/folder"));
      const env: Record<string, string> = {};
      for (const line of envText.split("\n").map((item) => item.trim()).filter(Boolean)) {
        const at = line.indexOf("=");
        if (at < 1) throw new Error(t('"{line}" is not NAME=value', { line }));
        env[line.slice(0, at).trim()] = line.slice(at + 1);
      }
      const created = await desktop.admin.createLocalMcp({ name: commandName.trim(), program, args, env });
      setCommandText("");
      setCommandName("");
      setEnvText("");
      setOpen((current) => ({ ...current, [created.id]: true }));
      props.onError("");
      await props.onChanged();
    } catch (reason) {
      props.onError(reason instanceof Error ? reason.message : t("Could not add the local MCP server"));
    }
  }

  async function allow(item: Mcp) {
    try {
      await desktop.admin.approveMcp(item.id, item.commandFingerprint ?? "");
      await desktop.admin.discoverMcp(item.id);
      props.onError("");
      await props.onChanged();
    } catch (reason) {
      props.onError(reason instanceof Error ? reason.message : t("Could not start the MCP server"));
      await props.onChanged();
    }
  }

  async function addRag() {
    try {
      await desktop.admin.createRag(ragUrl);
      setRagUrl("");
      props.onError("");
      await props.onChanged();
    } catch (reason) {
      props.onError(reason instanceof Error ? reason.message : t("Could not connect knowledge"));
    }
  }

  const isBuiltin = (item: Mcp) =>
    item.url.startsWith("builtin:") ||
    ["general-skills", "computer-use", "origin", "customizations", "cursor-computer-use", "cursor-origin", "antigravity-skills"].includes(item.id);

  const builtinServers = props.mcp.filter(isBuiltin);
  const installedServers = props.mcp.filter((item) => !isBuiltin(item));

  /** What a server is and where it runs, in the line under its name. */
  function about(item: Mcp) {
    const tools = item.tools.length === 1 ? t("1 tool") : t("{count} tools", { count: item.tools.length });
    if (!item.command) return isBuiltin(item) ? `${tools} · ${BUILT_IN_SUMMARIES[item.id] ?? t("Built in")}` : <>{tools} · <code>{item.url}</code></>;
    // One that waits to be allowed shows its command in full under it.
    return item.approval === "approved" ? <>{tools} · {t("Local Program")} · <code>{item.commandLine ?? item.command.program}</code></> : t("Local Program");
  }

  /** A server as a row: its name opens the list of its tools, and what can be done with it stands on the right edge. */
  function renderServer(item: Mcp) {
    const on = props.agent?.mcpConnectionIds.includes(item.id) ?? false;
    const builtin = isBuiltin(item);
    const expanded = open[item.id] ?? false;
    const waiting = item.command !== undefined && item.approval !== "approved";
    return (
      <SettingsRow key={item.id}>
        <button
          data-slot="row-text"
          className="-ml-1 flex min-w-0 flex-[1_1_220px] cursor-pointer items-start gap-1.5 text-left"
          type="button"
          aria-expanded={expanded}
          onClick={() => setOpen((current) => ({ ...current, [item.id]: !current[item.id] }))}
        >
          <ChevronMark className={classes("mt-0.5 size-4 flex-none text-(--subtle) transition-transform", expanded && "rotate-90")} />
          <span className="flex min-w-0 flex-col gap-0.5">
            <RowLabel>{item.name}</RowLabel>
            <RowDescription className={expanded ? undefined : "truncate text-nowrap"}>{about(item)}</RowDescription>
          </span>
        </button>
        <RowActions className="gap-1.5">
          {!builtin && !item.command && item.tools.length === 0 ? (
            <Button variant="outline" size="small" type="button" onClick={() => void connect(item)} title={t("List this server's tools, after signing in to it if it asked")}>
              {t("Connect")}
            </Button>
          ) : null}
          {confirming === item.id ? (
            <>
              <Button variant="danger" size="small" type="button" onClick={() => void removeServer(item.id)}>{t("Remove")}</Button>
              <Button variant="ghost" size="small" type="button" onClick={() => setConfirming(null)}>{t("Cancel")}</Button>
            </>
          ) : (
            <>
              <Button variant="ghost" size="small" type="button" className={classes("text-muted-foreground enabled:hover:text-foreground", builtin && ROW_END)} onClick={() => setConfiguringServer(item)} title={t("Configure {name}", { name: item.name })}>
                {t("Configure")}
              </Button>
              {builtin ? null : <Button variant="ghost" size="small" type="button" className={REMOVE} onClick={() => setConfirming(item.id)}>{t("Remove")}</Button>}
            </>
          )}
          {builtin ? null : (
            <Switch
              className="ml-1.5"
              checked={on}
              aria-label={item.name}
              disabled={!props.agent}
              onCheckedChange={(next) =>
                void props.onToggle({
                  mcpConnectionIds: next
                    ? [...(props.agent?.mcpConnectionIds ?? []), item.id]
                    : props.agent!.mcpConnectionIds.filter((id) => id !== item.id),
                })
              }
            />
          )}
        </RowActions>
        {waiting ? (
          <div className="flex w-full flex-col gap-2.5 pl-4.5">
            <p className="max-w-[38rem] text-xs text-pretty text-muted-foreground">
              <strong className="text-wait">{t("This server runs a program on your computer")}</strong>
              {t(", with your user account's permissions. Allow it only if you trust it. It starts with only a minimal environment, not the app's keys.")}
            </p>
            <CommandText>{item.commandLine}</CommandText>
            {item.command?.env?.length ? <RowDescription>{t("Environment variables: {names} (values hidden)", { names: item.command.env.join(", ") })}</RowDescription> : null}
            <Button className="self-start" variant="outline" size="small" type="button" onClick={() => void allow(item)}>{t("Allow and Start")}</Button>
          </div>
        ) : null}
        {expanded && item.tools.length ? (
          <div className="flex w-full flex-wrap gap-x-4 gap-y-1 pl-4.5 text-muted-foreground">
            {item.tools.map((tool) => <code className="text-xs" key={tool.toolId}>{tool.toolId}</code>)}
          </div>
        ) : null}
      </SettingsRow>
    );
  }

  return (
    <>
      <Section title={t("Installed MCP Servers")}>
        <SettingsCard>
          {installedServers.length === 0 ? <SettingsRow><RowDescription>{t("No external MCP servers installed yet.")}</RowDescription></SettingsRow> : null}
          {installedServers.map(renderServer)}
        </SettingsCard>
      </Section>

      <Section title={t("Connect an MCP server")}>
        <SettingsCard className="flex flex-col gap-3 py-4">
          <Tabs value={kind} onValueChange={(next) => setKind(next as "url" | "command")}>
            <TabsList aria-label={t("Kind of MCP server")}>
              <TabsTrigger value="url">URL</TabsTrigger>
              <TabsTrigger value="command">{t("Local Program")}</TabsTrigger>
            </TabsList>
          </Tabs>
          {kind === "url" ? (
            <form className="flex flex-col gap-3" onSubmit={(event) => { event.preventDefault(); if (url.trim()) void addMcp(); }}>
              <FormHint>{t("An MCP server reached over HTTP(S). Tools are discovered automatically.")}</FormHint>
              <div className="flex gap-2">
                <Input className="font-mono text-xs" aria-label={t("MCP server address")} value={url} placeholder="https://mcp.example.com/mcp" onChange={(event) => setUrl(event.target.value)} />
                <Button type="submit" disabled={!url.trim()}>{t("Connect MCP")}</Button>
              </div>
            </form>
          ) : (
            <form className="flex flex-col gap-3" onSubmit={(event) => { event.preventDefault(); if (commandText.trim()) void addLocal(); }}>
              <FormHint>
                {t("A server the app starts on this computer and talks to over stdio. It runs only after you allow its exact command. No shell is used, so ~, $VARIABLES and pipes are not expanded: write full paths.")}
              </FormHint>
              <Field label={t("Command")}>
                <Input className="font-mono text-xs" value={commandText} placeholder="npx -y @modelcontextprotocol/server-filesystem /Users/you/Documents" onChange={(event) => setCommandText(event.target.value)} />
              </Field>
              <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)] gap-x-4 gap-y-3">
                <Field label={t("Server name")}>
                  <Input value={commandName} placeholder={t("Name (optional)")} onChange={(event) => setCommandName(event.target.value)} />
                </Field>
                <Field label={t("Environment variables")}>
                  <Textarea className="resize-y font-mono text-xs field-sizing-fixed" value={envText} rows={2} placeholder={t("Environment variables, one per line (optional)\nGITHUB_TOKEN=…")} onChange={(event) => setEnvText(event.target.value)} />
                </Field>
              </div>
              <Button className="self-start" type="submit" disabled={!commandText.trim()}>{t("Add Local Server")}</Button>
            </form>
          )}
        </SettingsCard>
      </Section>

      <Section title={t("Built in")}>
        <SettingsCard>
          {builtinServers.length === 0 ? <SettingsRow><RowDescription>{t("No built-in skills available.")}</RowDescription></SettingsRow> : null}
          {builtinServers.map(renderServer)}
        </SettingsCard>
      </Section>

      <Section title={t("Knowledge & RAG Endpoints")}>
        <SettingsCard>
          {props.rag.map((item) => {
            const on = props.agent?.ragConnectionIds.includes(item.id) ?? false;
            return (
              <SettingsRow key={item.id}>
                <RowText>
                  <RowLabel>{item.name}</RowLabel>
                  <RowDescription className="font-mono">{item.url}</RowDescription>
                </RowText>
                <Switch
                  checked={on}
                  aria-label={item.name}
                  disabled={!props.agent}
                  onCheckedChange={(next) =>
                    void props.onToggle({
                      ragConnectionIds: next
                        ? [...(props.agent?.ragConnectionIds ?? []), item.id]
                        : props.agent!.ragConnectionIds.filter((id) => id !== item.id),
                    })
                  }
                />
              </SettingsRow>
            );
          })}
          <SettingsRow stacked>
            <form className="flex items-end gap-2" onSubmit={(event) => { event.preventDefault(); if (ragUrl.trim()) void addRag(); }}>
              <Field className="flex-1" label={t("Connect Knowledge URL")}>
                <Input className="font-mono text-xs" aria-label={t("Knowledge URL")} value={ragUrl} placeholder="http://127.0.0.1:4200/search" onChange={(event) => setRagUrl(event.target.value)} />
              </Field>
              <Button variant="outline" type="submit" disabled={!ragUrl.trim()}>{t("Connect Knowledge")}</Button>
            </form>
          </SettingsRow>
        </SettingsCard>
      </Section>

      {configuringServer && (
        <ConfigureMcpModal
          server={configuringServer}
          about={about(configuringServer)}
          onClose={() => setConfiguringServer(null)}
          onSave={async (disabledTools) => {
            try {
              await desktop.admin.updateMcp(configuringServer.id, { disabledTools });
              props.onError("");
              await props.onChanged();
            } catch (reason) {
              props.onError(reason instanceof Error ? reason.message : t("Could not save tool configuration"));
            }
          }}
          onReload={async () => {
            try {
              await desktop.admin.discoverMcp(configuringServer.id);
              props.onError("");
              await props.onChanged();
            } catch (reason) {
              props.onError(reason instanceof Error ? reason.message : t("Could not reload tools"));
            }
          }}
        />
      )}
    </>
  );
}
