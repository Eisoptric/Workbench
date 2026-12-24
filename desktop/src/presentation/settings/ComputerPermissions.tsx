import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { desktop } from "../../application/desktop";
import { t } from "../../domain/i18n";
import { Button } from "../ui/base/Button.js";
import { RowActions, RowDescription, RowLabel, RowText, SettingsRow, Status } from "./Parts";

type Which = "accessibility" | "screenRecording";

const ROWS: { which: Which; label: string; detail: string }[] = [
  { which: "accessibility", label: t("Accessibility"), detail: t("Lets agents click, type and read what is on screen.") },
  { which: "screenRecording", label: t("Screen Recording"), detail: t("Lets agents take screenshots to see what they are doing.") },
];

/**
 * Asks macOS for a permission from the app itself, so macOS shows its prompt and lists the app in System Settings;
 * in a plain browser (no desktop bridge) it opens the System Settings pane instead.
 */
export async function requestPermission(which: Which): Promise<void> {
  const request = (globalThis as { workbenchDesktop?: { requestPermission?: (which: Which) => Promise<{ granted: boolean }> } }).workbenchDesktop?.requestPermission;
  const answer = request ? await request(which).catch(() => ({ granted: false })) : { granted: false };
  if (!answer.granted) await desktop.admin.openPermissionPane(which).catch(() => undefined);
}

/** The computer-use permissions with their state, a Request button each, and a re-check while one is pending: rows of a card. */
export function ComputerPermissions() {
  const [asked, setAsked] = useState(false);
  // After a request the answer arrives in System Settings, not here: look again every few seconds.
  const { data: status = null } = useQuery({
    queryKey: ["admin", "computerPermissions"],
    queryFn: () => desktop.admin.computerPermissions(),
    refetchInterval: asked ? 3000 : false,
  });

  if (status && !status.required) {
    return (
      <SettingsRow>
        <RowDescription>{status.platform === "win32" ? t("Nothing to grant on Windows: agents can take screenshots and control apps already.") : t("Nothing to grant on this system: agents can take screenshots and control apps already.")}</RowDescription>
      </SettingsRow>
    );
  }
  return ROWS.map((row) => (
    <SettingsRow key={row.which}>
      <RowText>
        <RowLabel>{row.label}</RowLabel>
        <RowDescription>{row.detail}</RowDescription>
      </RowText>
      {status?.[row.which] ? (
        <Status state="good">{t("allowed")}</Status>
      ) : (
        <RowActions>
          <Button type="button" variant="outline" size="small" onClick={() => { setAsked(true); void requestPermission(row.which); }}>{t("Request")}</Button>
          <Button type="button" variant="outline" size="small" onClick={() => void desktop.admin.openPermissionPane(row.which)}>{t("Open System Settings")}</Button>
        </RowActions>
      )}
    </SettingsRow>
  ));
}
