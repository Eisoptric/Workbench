import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { desktop } from "../../application/desktop";
import { t } from "../../domain/i18n";
import type { PermissionLayer, PermissionRule, PermissionScope, Project } from "../../domain/model";
import { patternHint } from "../../domain/permissions";
import { Button } from "../ui/base/Button.js";
import { classes } from "../ui/base/classes.js";
import { Choice } from "../ui/base/Field.js";
import { Input } from "../ui/base/Input.js";
import { Explained } from "./Explained";
import { FormHint, REMOVE, ROW_END, RowDescription, RowLabel, RowText, RULE_COLUMNS, RuleCode, RuleEffect, RuleItem, RuleList, Section, SettingsCard, SettingsRow, Status } from "./Parts";

const EFFECTS: { id: PermissionRule["effect"]; label: string; hint: string }[] = [
  { id: "allow", label: t("allow"), hint: t("Allow runs without asking, in every approval mode.") },
  { id: "ask", label: t("ask"), hint: t("Ask always shows an approval card.") },
  { id: "deny", label: t("deny"), hint: t("Deny is refused; the agent is told why.") },
];

/** Each effect as the word on a rule's badge. */
const EFFECT_WORDS: Record<PermissionRule["effect"], string> = { allow: t("allow"), ask: t("ask"), deny: t("deny") };

/** The common tools, for the rule form; any other tool id can be typed. */
const TOOLS = ["code", "files", "web", "*"];

/** A rule's columns: what it does, the tool, the pattern, and taking it away. The form that adds one stands on the same. */
const COLUMNS = "grid-cols-[88px_104px_minmax(0,1fr)_auto]";

/**
 * One layer's rules, with a form to add one. Rules from the project's own files (`.workbench/settings.json`,
 * `.claude/settings.json`) are shown but edited in those files.
 */
export function RulesEditor(props: { layer: PermissionLayer; target: { projectId?: string; agentId?: string }; onChanged: (layers: PermissionLayer[]) => void; onError: (message: string) => void }) {
  const [tool, setTool] = useState("code");
  const [custom, setCustom] = useState("");
  const [pattern, setPattern] = useState("");
  const [effect, setEffect] = useState<PermissionRule["effect"]>("allow");
  const [busy, setBusy] = useState(false);
  const toolId = tool === "other" ? custom.trim() : tool;

  async function add(event: React.FormEvent) {
    event.preventDefault();
    if (!toolId || !pattern.trim()) return;
    setBusy(true);
    try {
      props.onChanged(await desktop.admin.addPermissionRule(props.layer.scope, { tool: toolId, pattern: pattern.trim(), effect }, props.target));
      setPattern("");
    } catch (reason) {
      props.onError(reason instanceof Error ? reason.message : t("Could not save the rule"));
    } finally {
      setBusy(false);
    }
  }

  /** A project file's allow rules: allowed under the exact complete policy shown by its fingerprint, or held again. */
  async function decideFile(allow: boolean) {
    const projectId = props.target.projectId;
    if (!projectId || !props.layer.path) return;
    setBusy(true);
    try {
      props.onChanged(allow
        ? await desktop.admin.approvePermissionFile(projectId, props.layer.path, props.layer.fingerprint ?? "")
        : await desktop.admin.revokePermissionFile(projectId, props.layer.path));
    } catch (reason) {
      props.onError(reason instanceof Error ? reason.message : t("Could not change the rules"));
    } finally {
      setBusy(false);
    }
  }

  async function remove(rule: PermissionRule) {
    setBusy(true);
    try {
      props.onChanged(await desktop.admin.removePermissionRule(props.layer.scope, rule, props.target));
    } catch (reason) {
      props.onError(reason instanceof Error ? reason.message : t("Could not remove the rule"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      {props.layer.rules.length ? (
        <RuleList>
          {props.layer.rules.map((rule, index) => (
            <RuleItem className={COLUMNS} key={`${rule.tool}:${rule.pattern}:${index}`}>
              <RuleEffect effect={rule.effect}>{EFFECT_WORDS[rule.effect] ?? rule.effect}</RuleEffect>
              <RuleCode className="text-muted-foreground">{rule.tool}</RuleCode>
              <RuleCode>{rule.pattern}</RuleCode>
              {props.layer.editable ? (
                <Button type="button" variant="ghost" size="small" className={classes(REMOVE, ROW_END)} disabled={busy} onClick={() => void remove(rule)} aria-label={t("Remove {tool} {pattern}", { tool: rule.tool, pattern: rule.pattern })}>
                  {t("Remove")}
                </Button>
              ) : null}
            </RuleItem>
          ))}
        </RuleList>
      ) : (
        <RowDescription>{props.layer.editable ? t("No rules yet.") : t("No rules.")}</RowDescription>
      )}
      {props.layer.editable ? (
        <form className="flex flex-col gap-1.5" onSubmit={(event) => void add(event)}>
          <div className={classes(RULE_COLUMNS, COLUMNS)}>
            <Choice ariaLabel={t("Effect")} value={effect} options={EFFECTS.map((item) => ({ value: item.id, label: item.label }))} onChange={(next) => setEffect(next as PermissionRule["effect"])} />
            <Choice ariaLabel={t("Tool")} value={tool} options={[...TOOLS.map((item) => ({ value: item, label: item === "*" ? t("any tool") : item })), { value: "other", label: t("other…") }]} onChange={setTool} />
            <div className="flex min-w-0 gap-2">
              {tool === "other" ? <Input aria-label={t("Tool id")} placeholder={t("tool id, e.g. github_*")} value={custom} onChange={(event) => setCustom(event.target.value)} /> : null}
              <Input className="font-mono text-xs" aria-label={t("Pattern")} placeholder={toolId === "files" ? "write src/**" : toolId === "code" ? "npm test *" : "*"} value={pattern} onChange={(event) => setPattern(event.target.value)} />
            </div>
            <Button type="submit" disabled={busy || !toolId || !pattern.trim()}>{t("Add rule")}</Button>
          </div>
          <FormHint>{patternHint(toolId)} {EFFECTS.find((item) => item.id === effect)?.hint}</FormHint>
        </form>
      ) : (
        <>
          {props.layer.held?.length ? (
            <div className="flex flex-col gap-2.5">
              <RowDescription>
                <strong className="text-wait">{t("Waiting for you.")}</strong> {t("These allow rules came with the folder, so they apply only after you allow them; until then these commands ask like any other. Allow them only if you trust whoever wrote this file:")} <code>{props.layer.path}</code>
              </RowDescription>
              <RuleList>
                {props.layer.held.map((rule, index) => (
                  <RuleItem className={COLUMNS} key={`held:${rule.tool}:${rule.pattern}:${index}`}>
                    <Status state="wait">{EFFECT_WORDS.allow}</Status>
                    <RuleCode className="text-muted-foreground">{rule.tool}</RuleCode>
                    <RuleCode>{rule.pattern}</RuleCode>
                  </RuleItem>
                ))}
              </RuleList>
              <Button type="button" variant="outline" size="small" className="self-start" disabled={busy || !props.target.projectId} onClick={() => void decideFile(true)}>{t("Allow these rules")}</Button>
            </div>
          ) : null}
          {props.layer.approved ? (
            <div className="flex flex-wrap items-center justify-between gap-x-5 gap-y-2">
              <RowDescription>{t("You allowed this file's allow rules under its complete policy; any effective rule change asks again.")}</RowDescription>
              <Button type="button" variant="outline" size="small" disabled={busy} onClick={() => void decideFile(false)}>{t("Revoke")}</Button>
            </div>
          ) : null}
          {props.layer.refused?.length ? (
            <RowDescription>
              {t("Never applied, since they would allow every call:")} {props.layer.refused.map((rule) => <code key={`${rule.tool}:${rule.pattern}`}>{rule.tool} {rule.pattern}</code>)}
            </RowDescription>
          ) : null}
          <RowDescription>{t("Read from this file in the project folder; edit it to change them:")} <code>{props.layer.path}</code></RowDescription>
        </>
      )}
    </>
  );
}

/** Settings → Permissions: the user's rules, then a project's or an agent's. */
export function PermissionsPage(props: { projects: Project[]; agents: { id: string; name: string }[]; onError: (message: string) => void }) {
  const queryClient = useQueryClient();
  const [target, setTarget] = useState<string>("user");
  const selection = target.startsWith("project:") ? { projectId: target.slice(8) } : target.startsWith("agent:") ? { agentId: target.slice(6) } : {};
  const queryKey = ["settings", "permissions", target] as const;

  const { data: layers = [], isPending: loading } = useQuery({
    queryKey,
    queryFn: async () => {
      try {
        return await desktop.admin.permissions(selection);
      } catch (reason) {
        props.onError(reason instanceof Error ? reason.message : t("Could not load permissions"));
        throw reason;
      }
    },
  });

  const setLayers = (next: PermissionLayer[]) => queryClient.setQueryData(queryKey, next);

  const shown = layers.filter((layer) => (target === "user" ? layer.scope === "user" : layer.scope !== "user"));
  return (
    <>
      <Explained summary={t("Rules decide which tool calls run, wait for you, or are refused, before any approval setting applies.")}>
        <li>{t("A rule names a tool and a pattern. Deny refuses the call, ask shows an approval card, and allow runs it without asking. Deny beats ask, and ask beats allow.")}</li>
        <li>{t("When no rule applies, the approval setting decides. In the default setting, sensitive commands always ask:")} <code>rm -rf</code>, <code>sudo</code>, <code>git push --force</code>, {t("deleting files, and paths outside the project.")}</li>
        <li>{t("Rules in these project files apply too:")} <code>.workbench/settings.json</code>, <code>.claude/settings.json</code> (<code>permissions</code>). {t("They come with the folder (a cloned repository, say), so their deny and ask rules apply at once, but their allow rules only after you allow them in the project's rules here.")}</li>
        <li>{t("A rule that allows every command is never applied.")}</li>
      </Explained>
      <Section title={t("Rules for")}>
        <SettingsCard>
          <SettingsRow>
            <RowText>
              <RowLabel>{t("Scope")}</RowLabel>
              <RowDescription>{t("Everywhere applies to every agent in every project; a project's or an agent's rules add to it.")}</RowDescription>
            </RowText>
            <Choice
              className="w-48"
              ariaLabel={t("Rules for")}
              value={target}
              options={[
                { value: "user", label: t("Everywhere") },
                ...props.projects.map((project) => ({ value: `project:${project.id}`, label: project.name, group: t("Projects") })),
                ...props.agents.map((agent) => ({ value: `agent:${agent.id}`, label: agent.name, group: t("Agents") })),
              ]}
              onChange={setTarget}
            />
          </SettingsRow>
          {loading ? <SettingsRow><RowDescription>{t("Loading…")}</RowDescription></SettingsRow> : shown.map((layer) => (
            <SettingsRow stacked key={layer.scope}>
              <RowLabel className={layer.path ? "font-mono text-xs" : undefined}>{layer.scope === "user" ? t("Everywhere") : layer.label}</RowLabel>
              <RulesEditor layer={layer} target={selection} onChanged={setLayers} onError={props.onError} />
            </SettingsRow>
          ))}
        </SettingsCard>
      </Section>
    </>
  );
}

/** The project settings tab's section: the project's rules and the ones read from its files. */
export function ProjectPermissions(props: { project: Project; onError: (message: string) => void }) {
  const queryClient = useQueryClient();
  const queryKey = ["settings", "permissions", `project:${props.project.id}`] as const;
  const { data: layers = [] } = useQuery({
    queryKey,
    queryFn: async () => {
      try {
        return await desktop.admin.permissions({ projectId: props.project.id });
      } catch (reason) {
        props.onError(reason instanceof Error ? reason.message : t("Could not load permissions"));
        throw reason;
      }
    },
  });
  const setLayers = (next: PermissionLayer[]) => queryClient.setQueryData(queryKey, next);
  return (
    <Section title={t("Permissions")}>
      <SettingsCard>
        {layers.filter((layer) => layer.scope !== "user").map((layer) => (
          <SettingsRow stacked key={layer.scope}>
            <RowLabel className={layer.path ? "font-mono text-xs" : undefined}>{layer.scope === "project" ? t("This project") : layer.label}</RowLabel>
            <RulesEditor layer={layer} target={{ projectId: props.project.id }} onChanged={setLayers} onError={props.onError} />
          </SettingsRow>
        ))}
        {layers.length ? null : <SettingsRow><RowDescription>{t("Loading…")}</RowDescription></SettingsRow>}
      </SettingsCard>
    </Section>
  );
}

export const SCOPE_CHOICES: { id: PermissionScope; label: string }[] = [
  { id: "project", label: t("this project") },
  { id: "agent", label: t("this agent") },
  { id: "user", label: t("everywhere") },
];
