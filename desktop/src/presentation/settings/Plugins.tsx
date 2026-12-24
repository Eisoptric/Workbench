import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { desktop } from "../../application/desktop";
import { t } from "../../domain/i18n";
import { askToConfirm } from "../../infrastructure/confirm";
import { Button } from "../ui/base/Button.js";
import { Input } from "../ui/base/Input.js";
import { Switch } from "../ui/base/Switch.js";
import { HookList } from "./Hooks";
import { FormHint, REMOVE, RowActions, RowDescription, RowLabel, RowText, Section, SettingsCard, SettingsRow, Status } from "./Parts";

/** Settings → Plugins: install from a folder or a git URL, turn on or off, allow a plugin's hooks, remove it. */
export function PluginsPage(props: { onError: (message: string) => void; onChanged?: () => void }) {
  const [source, setSource] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const query = useQuery({
    queryKey: ["admin", "plugins"],
    queryFn: async () => {
      try {
        return await desktop.admin.plugins();
      } catch (reason) {
        props.onError(reason instanceof Error ? reason.message : t("Could not load plugins"));
        throw reason;
      }
    },
  });
  const plugins = query.data ?? [];

  async function act(key: string, action: () => Promise<unknown>) {
    setBusy(key);
    try {
      await action();
      props.onError("");
      await query.refetch();
      props.onChanged?.();
    } catch (reason) {
      props.onError(reason instanceof Error ? reason.message : t("Something went wrong"));
    } finally {
      setBusy(null);
    }
  }

  async function pickFolder() {
    const picked = await (globalThis as { workbenchDesktop?: { pickFolders?: () => Promise<string[]> } }).workbenchDesktop?.pickFolders?.();
    if (picked?.[0]) setSource(picked[0]);
  }

  return (
    <>
      <Section title={t("Installed")}>
        <SettingsCard>
          {plugins.length ? null : <SettingsRow><RowDescription>{query.isPending ? t("Loading…") : t("No plugins installed.")}</RowDescription></SettingsRow>}
          {plugins.map((plugin) => (
            <SettingsRow key={plugin.name}>
              <RowText>
                <RowLabel>
                  {plugin.name}
                  {plugin.version ? <span className="text-xs font-normal text-muted-foreground"> {plugin.version}</span> : null}
                </RowLabel>
                {plugin.description ? <RowDescription>{plugin.description}</RowDescription> : null}
                <RowDescription>
                  {[
                    plugin.skills.length ? `${plugin.skills.length === 1 ? t("1 skill") : t("{count} skills", { count: plugin.skills.length })} (${plugin.skills.join(", ")})` : "",
                    plugin.mcpServers.length ? (plugin.mcpServers.length === 1 ? t("1 MCP server (allow it under MCP & Skills)") : t("{count} MCP servers (allow each under MCP & Skills)", { count: plugin.mcpServers.length })) : "",
                  ].filter(Boolean).join(" · ") || t("Nothing the app can use yet")}
                  {` · ${t("from {source}", { source: plugin.source })}`}
                </RowDescription>
              </RowText>
              <RowActions className="gap-3 self-start">
                <Button
                  type="button"
                  variant="ghost"
                  size="small"
                  className={REMOVE}
                  disabled={busy !== null}
                  onClick={async () => {
                    if (await askToConfirm(t("Remove {name}? Its files and its MCP servers are removed.", { name: plugin.name }))) void act(`remove:${plugin.name}`, () => desktop.admin.removePlugin(plugin.name));
                  }}
                >
                  {t("Remove")}
                </Button>
                <Switch checked={plugin.enabled} disabled={busy !== null} aria-label={plugin.name} onCheckedChange={(next) => void act(`toggle:${plugin.name}`, () => desktop.admin.setPluginEnabled(plugin.name, next))} />
              </RowActions>
              {plugin.hooks.length ? (
                <div className="flex w-full flex-col gap-1">
                  <div className="flex flex-wrap items-center justify-between gap-x-5 gap-y-2">
                    <span className="flex flex-wrap items-center gap-x-3 text-xs">
                      <span className="font-medium">{plugin.hooks.length === 1 ? t("1 hook") : t("{count} hooks", { count: plugin.hooks.length })}</span>
                      <Status state={plugin.hooksApproved ? "good" : "wait"}>{plugin.hooksApproved ? t("Allowed") : t("Not running: needs your approval")}</Status>
                    </span>
                    {!plugin.hooksApproved && plugin.enabled ? (
                      <Button type="button" variant="outline" size="small" disabled={busy !== null} onClick={() => void act(`hooks:${plugin.name}`, () => desktop.admin.approvePluginHooks(plugin.name, plugin.hooksFingerprint!))}>
                        {t("Allow These Hooks")}
                      </Button>
                    ) : null}
                  </div>
                  <HookList hooks={plugin.hooks} />
                </div>
              ) : null}
            </SettingsRow>
          ))}
        </SettingsCard>
      </Section>

      <Section title={t("Install a plugin")}>
        <SettingsCard>
          <form
            className="flex flex-col gap-3 py-4"
            onSubmit={(event) => {
              event.preventDefault();
              if (source.trim()) void act("install", async () => { await desktop.admin.installPlugin(source.trim()); setSource(""); });
            }}
          >
            <FormHint>
              {t("A plugin bundles skills, hooks and MCP servers in one folder with a plugin.json; Claude Code plugins (.claude-plugin/plugin.json) install as they are. Installing copies the folder, or clones the git repository, into the app and runs nothing: its hooks and local MCP servers each wait for your approval.")}
            </FormHint>
            <div className="flex flex-wrap items-center gap-2">
              <Input className="w-auto flex-[1_1_240px] font-mono text-xs" aria-label={t("Plugin folder or git URL")} placeholder={t("/path/to/plugin or https://github.com/owner/plugin")} value={source} onChange={(event) => setSource(event.target.value)} />
              <Button type="button" variant="outline" onClick={() => void pickFolder()}>{t("Choose Folder…")}</Button>
              <Button type="submit" disabled={busy !== null || !source.trim()}>{busy === "install" ? t("Installing…") : t("Install")}</Button>
            </div>
          </form>
        </SettingsCard>
      </Section>
    </>
  );
}
