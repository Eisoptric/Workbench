import { useState } from "react";
import { desktop } from "../../application/desktop.js";
import { t } from "../../domain/i18n.js";
import { Button } from "../ui/base/Button.js";
import { messageOf } from "../ui/Parts.js";

/** Preview exactly the version being restored. Execution remains a separate action. */
export function Rebuild({
  project,
  version,
  notify,
  select,
}: {
  project: string;
  version: string;
  notify: (message: string) => void;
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
        notify(t("Source restored. Review the command before running."));
      } else set(result);
    } catch (e) {
      notify(messageOf(e));
      set(undefined);
    } finally {
      working(false);
    }
  }
  return (
    <div className="my-2 rounded-md border border-border p-3 text-sm">
      <Button disabled={busy} onClick={() => void rebuild()}>
        {t("Preview local rebuild")} · {version}
      </Button>
      {preview && (
        <div className="mt-2 wrap-anywhere">
          <p>{t("Saved files will be copied into a new folder. No commands will run.")}</p>
          <pre className="whitespace-pre-wrap">{preview.command}</pre>
          {preview.files.map((f) => (
            <p key={f.path}>
              {f.path} · <code>{f.sha256}</code>
            </p>
          ))}
          {preview.missing.length > 0 && (
            <p>
              {t("Missing dependencies")} · {preview.missing.join(", ")}
              <small className="block">{t("Put missing source files under incoming/sources/ using the listed paths, then preview again. Hashes must match.")}</small>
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
