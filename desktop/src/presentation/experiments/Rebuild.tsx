import { useState } from "react";
import { desktop } from "../../application/desktop.js";
import { t } from "../../domain/i18n.js";
import { Button } from "../ui/base/Button.js";
import { messageOf, type Notify } from "../ui/Parts.js";

/** Preview exactly the version being restored. Execution remains a separate action. */
export function Rebuild({
  project,
  version,
  number,
  notify,
  select,
}: {
  project: string;
  version: string;
  /** What the version is called: v1, v2 and so on. */
  number: number;
  notify: Notify;
  select: (id: string) => void;
}) {
  const [preview, set] = useState<Awaited<ReturnType<typeof desktop.research.rebuild>>>();
  const [busy, working] = useState(false);
  async function rebuild(token?: string) {
    working(true);
    try {
      const result = await desktop.research.rebuild(project, version, token);
      if (result.experimentId) {
        select(result.experimentId);
        notify(t("Source restored. Review the command before running."), "good");
      } else set(result);
    } catch (e) {
      notify(messageOf(e));
      set(undefined);
    } finally {
      working(false);
    }
  }
  return (
    <div className="py-2.5 text-sm">
      <Button variant="outline" size="small" title={version} disabled={busy} onClick={() => void rebuild()}>
        {t("Preview local rebuild")} · v{number}
      </Button>
      {preview && (
        <div className="mt-3 flex flex-col items-start gap-2 text-xs wrap-anywhere">
          <p className="text-muted-foreground">{t("Saved files will be copied into a new folder. No commands will run.")}</p>
          <pre className="whitespace-pre-wrap">{preview.command}</pre>
          <div>
            {preview.files.map((f) => (
              <p key={f.path}>
                {f.path} · <code>{f.sha256}</code>
              </p>
            ))}
          </div>
          {preview.missing.length > 0 && (
            <p>
              {t("Missing dependencies")} · {preview.missing.join(", ")}
              <small className="block text-xs text-muted-foreground">
                {t("Put missing source files under incoming/sources/ using the listed paths, then preview again. Hashes must match.")}
              </small>
            </p>
          )}
          <Button disabled={busy || !preview.files.length || !!preview.missing.length} onClick={() => void rebuild(preview.token)}>
            {t("Restore files and freeze a new version")}
          </Button>
        </div>
      )}
    </div>
  );
}
