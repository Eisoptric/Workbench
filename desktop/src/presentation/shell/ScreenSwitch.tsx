import type { Destination } from "../../domain/study-scope.js";
import { StudyProvider, useStudy } from "./StudyContext.js";
import { Activity, lazy, Suspense, useState, type ReactNode } from "react";
import { t } from "../../domain/i18n.js";
import type { Project } from "../../domain/model.js";
import type { SampleItem } from "../../domain/research.js";
import { AssistantPanel } from "../assistant/AssistantPanel.js";
import { Data } from "../data/Data.js";
import { Environment } from "../environment/Environment.js";
import { Experiments } from "../experiments/Experiments.js";
import { Home } from "../home/Home.js";
import { Inspect } from "../inspect/Inspect.js";
import { Lineage } from "../lineage/Lineage.js";
import { Protection } from "../protection/Protection.js";
import { Samples } from "../samples/Samples.js";
import { Tasks } from "../tasks/Tasks.js";
import type { Notify } from "../ui/Parts.js";
import { Split } from "../ui/Split.js";
import { classes } from "../ui/base/classes.js";
import { Workspace, type WorkspaceFocus } from "../workspace/Workspace.js";
import type { Screen } from "./navigation.js";

const Studio = lazy(() => import("../studio/Studio.js"));

/** What the shell gives every screen. */
export interface ScreenProps {
  project: Project;
  go: (screen: Screen) => void;
  notify: Notify;
}

/** The current screen, with the assistant beside it when open. The workspace stays mounted so its editor keeps undo history and unsaved text. */
export function ScreenSwitch(
  props: ScreenProps & {
    destination: Destination;
    navigate: (page: Destination) => void;
    screen: Screen;
    /** Where the question is chosen: in the title bar, which this sits under. */
    scopeSlot: HTMLElement | null;
    assistant: boolean;
    onDismissAssistant: () => void;
    onOpenSettings: () => void;
  },
) {
  const { destination, navigate, screen, scopeSlot, assistant, onDismissAssistant, onOpenSettings, ...shared } = props;
  const [workspaceFocus, setWorkspaceFocus] = useState<WorkspaceFocus | null>(null);
  const [studioOpened, setStudioOpened] = useState(false);
  if (screen === "Studio" && !studioOpened) setStudioOpened(true);
  const [reviewed, setReviewed] = useState<SampleItem | null>(null);
  const focus: WorkspaceFocus | null =
    screen === "Samples"
      ? { file: null, selection: null, run: null, errorOutput: "", sample: reviewed }
      : screen === "Workspace"
        ? workspaceFocus
        : null;
  return (
    <StudyProvider {...shared} destination={destination} navigate={navigate} scopeSlot={scopeSlot} assistant={assistant}>
      <Split
        id="assistant"
        side="right"
        size={340}
        minimum={260}
        open={assistant}
        onDismiss={onDismissAssistant}
        label={t("Research assistant")}
        pane={
          <AssistantPlace>
            <AssistantPanel {...shared} screen={screen} focus={focus} onOpenSettings={onOpenSettings} />
          </AssistantPlace>
        }
      >
        <div className="flex min-h-0 min-w-0 flex-1 flex-col [&[hidden]]:hidden" hidden={screen !== "Workspace"}>
          <Workspace {...shared} onFocus={setWorkspaceFocus} />
        </div>
        {studioOpened ? (
          <Activity mode={screen === "Studio" ? "visible" : "hidden"}>
            <Suspense>
              <Studio {...shared} />
            </Suspense>
          </Activity>
        ) : null}
        {screen === "Home" ? <Home {...shared} /> : null}
        {screen === "Lineage" ? <Lineage {...shared} /> : null}
        {screen === "Experiments" ? <Experiments {...shared} /> : null}
        {screen === "Samples" ? <Samples {...shared} onReview={setReviewed} /> : null}
        {screen === "Data" ? <Data {...shared} /> : null}
        {screen === "Inspect" ? <Inspect {...shared} /> : null}
        {screen === "Tasks" ? <Tasks {...shared} onOpenSettings={onOpenSettings} /> : null}
        {screen === "Protection" ? <Protection {...shared} /> : null}
        {screen === "Environment" ? <Environment {...shared} /> : null}
      </Split>
    </StudyProvider>
  );
}

/** The assistant, or the evidence someone opened over it where there is no room for both. It goes on behind that: put to sleep, it
 * would come back on the last chat it remembers, with the draft of a new one in its box. */
function AssistantPlace(props: { children: ReactNode }) {
  const { inspector } = useStudy();
  return (
    <>
      <div className={classes("min-h-0 flex-1 flex-col", inspector ? "hidden" : "flex")}>{props.children}</div>
      {inspector}
    </>
  );
}
