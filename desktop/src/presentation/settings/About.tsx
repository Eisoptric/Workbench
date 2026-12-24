import workbenchIcon from "../../assets/workbench-icon.png";
import type { RuntimeInfo } from "../../domain/model";
import { Button } from "../ui/base/Button.js";
import { classes } from "../ui/base/classes.js";
import { t } from "../../domain/i18n";
import { Section, SettingsCard } from "./Parts";

const PARTS: { name: string; role: string; body: string }[] = [
  {
    name: t("Research workbench"),
    role: t("This window"),
    body: t("Your questions, code, experiments, models, samples and findings, with a research assistant beside them."),
  },
  {
    name: "Eisoptric Workbench Runtime",
    role: t("The local core"),
    body: t("Runs on this computer at 127.0.0.1. It runs your experiments, calls the models, keeps your keys, and writes research records as plain files in each project."),
  },
];

const FEATURES: { title: string; body: string }[] = [
  {
    title: t("Experiments you can trust"),
    body: t("A run freezes what it computed. Only runs measured the same way are compared, and a verdict is always yours to set."),
  },
  {
    title: t("A line of models"),
    body: t("Follow checkpoints and their fine-tuned branches, read one sample across them, and look inside to see what changed."),
  },
  {
    title: t("As much AI as you want"),
    body: t("In each chat, the assistant only reads, proposes changes for you to approve, or works on a task apart until you merge it."),
  },
  {
    title: t("Your models"),
    body: t("Claude through your Claude plan, Codex through your ChatGPT plan, API keys for Anthropic, OpenAI, Google and DeepSeek, or a local model from a server on this computer such as LM Studio or Ollama."),
  },
  {
    title: t("Projects are real folders"),
    body: t("An agent works in a folder only after you allow it, and you can take that back at any time. Its edits can be reviewed and reverted."),
  },
  {
    title: t("Stays on this computer"),
    body: t("The runtime listens only on 127.0.0.1 behind a session token. Telemetry stays here unless you send it somewhere, and every request it sends is in the network log."),
  },
];

/** Settings → About: what Eisoptric Workbench is, this installation's details, then what it is made of and what it does. */
export function About(props: { info: RuntimeInfo; version?: string; onRerunOnboarding?: () => void }) {
  const listen = props.info.listen.replace(/^https?:\/\//, "");
  return (
    <>
      <div>
        <header className="flex flex-wrap items-center gap-4">
          <img className="size-14 flex-none" src={workbenchIcon} alt="" width={56} height={56} />
          <div className="min-w-0 flex-[1_1_220px]">
            <h3 className="study-heading">Eisoptric Workbench</h3>
            <p className="text-muted-foreground">{t("A workbench for AI research, on your own computer.")}</p>
          </div>
          {props.onRerunOnboarding ? (
            <Button type="button" variant="outline" size="small" onClick={props.onRerunOnboarding} title={t("Show the tour again")}>
              {t("Take the tour again")}
            </Button>
          ) : null}
        </header>
        <p className="mt-4 max-w-[38rem] text-pretty">
          {t("Eisoptric Workbench is a desktop workbench for AI research. Read the method, write the code yourself, run the experiment and inspect every sample, with as much help from AI as you choose. The app and its runtime run locally, and your records stay in your project.")}
        </p>
      </div>

      <Section title={t("This installation")}>
        <SettingsCard>
          <Fact name={t("Version")}>{props.version ?? props.info.version}</Fact>
          <Fact name={t("Runtime")} code>{listen}</Fact>
          <Fact name={t("Workspace")}>{props.info.name}</Fact>
          <Fact name={t("Data folder")} code>~/.workbench-app</Fact>
          {props.info.secrets ? (
            <Fact name={t("API keys")}>{props.info.secrets.encrypted ? t("Encrypted (AES-256-GCM), key in the {store}", { store: props.info.secrets.label }) : t("Not encrypted")}</Fact>
          ) : null}
          <Fact name={t("Runtime ID")} code>{props.info.runtimeId}</Fact>
        </SettingsCard>
      </Section>

      <Section title={t("How it fits together")}>
        <SettingsCard>
          {PARTS.map((part) => <Part key={part.name} name={part.name} role={part.role}>{part.body}</Part>)}
        </SettingsCard>
      </Section>

      <Section title={t("What it does")}>
        <SettingsCard>
          {FEATURES.map((feature) => <Part key={feature.title} name={feature.title}>{feature.body}</Part>)}
        </SettingsCard>
      </Section>
    </>
  );
}

/** A name in a column of its own, and what belongs to it beside it. */
const LINE = "grid grid-cols-[172px_minmax(0,1fr)] gap-x-5 gap-y-0.5 py-2.75 not-first:border-t not-first:border-border max-[760px]:grid-cols-1";

/** One fact about this installation; `code` is a path, an address or an id. */
function Fact(props: { name: string; code?: boolean; children: string }) {
  return (
    <div className={classes(LINE, "items-baseline")}>
      <span className="text-muted-foreground">{props.name}</span>
      <span className={classes("min-w-0 [overflow-wrap:anywhere]", props.code && "font-mono text-xs")}>{props.children}</span>
    </div>
  );
}

/** One part of the app, or one thing it does, in a sentence or two. */
function Part(props: { name: string; role?: string; children: string }) {
  return (
    <div className={LINE}>
      <span className="font-medium">
        {props.name}
        {props.role ? <small className="block font-normal text-muted-foreground">{props.role}</small> : null}
      </span>
      <span className="min-w-0 text-pretty text-muted-foreground">{props.children}</span>
    </div>
  );
}
