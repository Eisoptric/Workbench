import { useEffect, useState } from "react";
import { desktop } from "../../application/desktop";
import { ProjectPermissions } from "./Permissions";
import { InstructionsReview, useInstructions } from "../InstructionFiles";
import type { Project, SandboxMode, SandboxSettings } from "../../domain/model";
import { askToConfirm } from "../../infrastructure/confirm";
import { Button } from "../ui/base/Button.js";
import { classes } from "../ui/base/classes.js";
import { Choice } from "../ui/base/Field.js";
import { Input } from "../ui/base/Input.js";
import { Switch } from "../ui/base/Switch.js";
import { Textarea } from "../ui/base/Textarea.js";
import { CheckMark } from "../ui/Icons.js";
import { REMOVE, ROW_END, RowActions, RowDescription, RowLabel, RowText, Section, SettingsCard, SettingsRow } from "./Parts";
import { t } from "../../domain/i18n";

export function ProjectSettingsTab(props: {
  project: Project;
  onError: (message: string) => void;
  onRemoved?: () => void;
}) {
  const [rules, setRules] = useState("");
  // The rules as they are in the project, so that Save is offered only for a change.
  const [keptRules, setKeptRules] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [verifyCommand, setVerifyCommand] = useState(props.project.verifyCommand ?? "");
  const [keptVerify, setKeptVerify] = useState(props.project.verifyCommand ?? "");
  const [verifySaved, setVerifySaved] = useState(false);
  const [sandbox, setSandbox] = useState<SandboxSettings | null>(props.project.sandbox ?? null);
  const { instructions, set: setInstructions, refresh: refreshInstructions } = useInstructions(props.project.id);

  async function chooseSandbox(next: SandboxSettings | null) {
    const previous = sandbox;
    setSandbox(next);
    try {
      await desktop.projects.update(props.project.id, { sandbox: next });
    } catch (reason) {
      setSandbox(previous);
      props.onError(reason instanceof Error ? reason.message : t("Could not save"));
    }
  }

  /** Takes the project and its chats out of the app. Its folder and everything in it stay. */
  async function removeProject() {
    if (!await askToConfirm(t("Remove {name} from the app? Its chats go with it. The folder and its files stay where they are.", { name: props.project.name }))) return;
    try {
      await desktop.projects.delete(props.project.id);
      props.onRemoved?.();
    } catch (reason) {
      props.onError(reason instanceof Error ? reason.message : t("Could not remove the project"));
    }
  }

  async function saveVerify() {
    try {
      await desktop.projects.update(props.project.id, { verifyCommand: verifyCommand.trim() });
      setKeptVerify(verifyCommand.trim());
      setVerifySaved(true);
      setTimeout(() => setVerifySaved(false), 2000);
    } catch (reason) {
      props.onError(reason instanceof Error ? reason.message : t("Could not save"));
    }
  }

  useEffect(() => {
    let active = true;
    setLoading(true);
    desktop.projects
      .getRules(props.project.id)
      .then((result) => {
        if (!active) return;
        setRules(result.content);
        setKeptRules(result.content);
        setLoading(false);
      })
      .catch(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [props.project.id]);

  async function saveRules() {
    setSaving(true);
    try {
      await desktop.projects.saveRules(props.project.id, rules);
      setKeptRules(rules);
      await refreshInstructions();
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
    } catch (reason) {
      props.onError(reason instanceof Error ? reason.message : t("Failed to save project rules"));
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <Section title={t("Project Details")}>
        <SettingsCard>
          <SettingsRow>
            <RowText>
              <RowLabel>{t("Workspace Path")}</RowLabel>
              <RowDescription className="font-mono">{props.project.path}</RowDescription>
            </RowText>
            <RowActions>
              <Button type="button" variant="outline" size="small" onClick={() => void desktop.projects.openInTerminal(props.project.id)}>
                {t("Open in Terminal")}
              </Button>
              <Button type="button" variant="outline" size="small" onClick={() => void desktop.projects.openInFolder(props.project.id)}>
                {t("Reveal in Finder")}
              </Button>
            </RowActions>
          </SettingsRow>
          {props.project.gitBranch ? (
            <SettingsRow>
              <RowText>
                <RowLabel>{t("Git Branch")}</RowLabel>
              </RowText>
              <code className="text-xs text-muted-foreground">{props.project.gitBranch}</code>
            </SettingsRow>
          ) : null}
        </SettingsCard>
      </Section>

      <Section title={t("Check After Changes")}>
        <SettingsCard>
          <SettingsRow>
            <RowText>
              <RowLabel>{t("Verify command")}</RowLabel>
              <RowDescription>{t('Run after an agent changes files here; a failure goes straight back to the agent to fix (at most twice per message). Use "auto" for package.json\'s typecheck or lint script, or leave empty to skip.')}</RowDescription>
            </RowText>
            <form className="flex w-full items-center gap-2" onSubmit={(event) => { event.preventDefault(); void saveVerify(); }}>
              <Input className="font-mono text-xs" aria-label={t("Verify command")} value={verifyCommand} placeholder={t("auto, or e.g. npm test")} onChange={(event) => setVerifyCommand(event.target.value)} />
              <Button type="submit" variant="outline" disabled={keptVerify === verifyCommand.trim()}>{verifySaved ? <><CheckMark />{t("Saved")}</> : t("Save")}</Button>
            </form>
          </SettingsRow>
        </SettingsCard>
      </Section>

      <Section title={t("Sandbox")}>
        <SettingsCard>
          <SettingsRow>
            <RowText>
              <RowLabel>{t("Commands in this project")}</RowLabel>
              <RowDescription>{t("Overrides the sandbox under Settings → General for commands run here. Workspace confines writes to this folder; Read-only allows none; Off runs commands as you.")}</RowDescription>
            </RowText>
            <Choice
              className="w-40"
              ariaLabel={t("Sandbox for this project")}
              value={sandbox?.mode ?? "inherit"}
              options={[{ value: "inherit", label: t("Same as General") }, { value: "workspace-write", label: t("Workspace") }, { value: "read-only", label: t("Read-only") }, { value: "off", label: t("Off") }]}
              onChange={(next) => void chooseSandbox(next === "inherit" ? null : { mode: next as SandboxMode, network: sandbox?.network ?? true })}
            />
          </SettingsRow>
          {sandbox ? (
            <SettingsRow>
              <RowText>
                <RowLabel>{t("Network")}</RowLabel>
                <RowDescription>{t("Whether sandboxed commands may use the network (package installs, git push, curl). Off blocks every connection except local sockets; the agent can still ask to run a command outside the sandbox.")}</RowDescription>
              </RowText>
              <Switch checked={sandbox.network} aria-label={t("Network for commands")} onCheckedChange={(next) => void chooseSandbox({ ...sandbox, network: next })} />
            </SettingsRow>
          ) : null}
        </SettingsCard>
      </Section>

      <ProjectPermissions project={props.project} onError={props.onError} />

      {instructions ? (
        <Section title={t("Instruction files")}>
          <SettingsCard className="py-3.5">
            <InstructionsReview projectId={props.project.id} instructions={instructions} onChanged={setInstructions} onError={props.onError} />
          </SettingsCard>
        </Section>
      ) : null}

      <Section title={t("Project Rules & Custom Instructions")}>
        <SettingsCard>
          <SettingsRow stacked>
            <RowDescription>{t("Custom instructions for agents working in this project (.cursorrules / AGENTS.md).")}</RowDescription>
            <Textarea
              aria-label={t("Project Rules & Custom Instructions")}
              className="resize-y font-mono text-xs field-sizing-fixed"
              rows={8}
              value={rules}
              disabled={loading}
              placeholder={loading ? t("Loading project rules…") : t("Add custom instructions for this project…")}
              onChange={(event) => {
                setRules(event.target.value);
                setSaved(false);
              }}
            />
            <Button type="button" variant="outline" size="small" className="self-start" disabled={saving || loading || rules === keptRules} onClick={() => void saveRules()}>
              {saving ? t("Saving…") : saved ? <><CheckMark />{t("Saved")}</> : t("Save Rules")}
            </Button>
          </SettingsRow>
        </SettingsCard>
      </Section>

      <Section title={t("Actions")}>
        <SettingsCard>
          <SettingsRow>
            <RowText>
              <RowLabel>{t("Remove from the app")}</RowLabel>
              <RowDescription>{t("Its chats go with it. The folder and its files stay where they are.")}</RowDescription>
            </RowText>
            <Button type="button" variant="ghost" size="small" className={classes(REMOVE, ROW_END)} aria-label={t("Remove from the app")} onClick={() => void removeProject()}>
              {t("Remove")}
            </Button>
          </SettingsRow>
        </SettingsCard>
      </Section>
    </>
  );
}
