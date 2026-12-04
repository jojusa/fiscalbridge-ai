"use client";

// "Delete my data" (Requirement 14.6). A confirmation step precedes the call
// to POST /api/session/delete, which erases every record of the Demo_Session
// and clears the session cookie. On success the browser's workspace keys
// (`fiscalbridge.*`) are cleared too, since they point at imports that no
// longer exist, and the user is sent to the landing screen with a confirmation
// message. The next request starts a fresh, empty Demo_Session.

import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";
import { callApi, type ApiFailure } from "../client/api";
import { clearWorkspace } from "../client/workspace-store";
import { t } from "../i18n/t";
import { ApiErrorAlert } from "./api-error-alert";
import { ui } from "./ui";

export function DeleteDataButton() {
  const router = useRouter();
  const baseId = useId();
  const titleId = `${baseId}-title`;
  const bodyId = `${baseId}-body`;
  const statusId = `${baseId}-status`;
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiFailure | undefined>(undefined);
  const confirmRef = useRef<HTMLHeadingElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (confirming) confirmRef.current?.focus();
  }, [confirming]);

  async function remove(): Promise<void> {
    setBusy(true);
    setError(undefined);
    // 204 No Content: no JSON body, so a parse failure here is expected and ignored.
    const outcome = await callApi<unknown>("/api/session/delete", { method: "POST" });
    if (!outcome.ok && outcome.error.code !== "RESPONSE_INVALID") {
      setError(outcome.error);
      setBusy(false);
      setConfirming(false);
      return;
    }
    clearWorkspace();
    // Stay busy until the landing screen replaces this page.
    router.push("/?deleted=1");
  }

  if (confirming) {
    return (
      <div
        role="alertdialog"
        aria-labelledby={titleId}
        aria-describedby={bodyId}
        className="flex flex-col gap-3 rounded-fb-md border border-tone-crimson-border bg-tone-crimson-bg p-4 text-tone-crimson-fg"
        data-testid="delete-confirmation"
      >
        <h3 id={titleId} ref={confirmRef} tabIndex={-1} className="font-semibold">
          {t("deleteData.confirmTitle")}
        </h3>
        <p id={bodyId} className="text-sm">
          {t("deleteData.confirmBody")}
        </p>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            className={ui.buttonPrimary}
            disabled={busy}
            aria-describedby={statusId}
            data-testid="delete-confirm"
            onClick={() => {
              void remove();
            }}
          >
            {busy ? t("deleteData.deleting") : t("deleteData.confirm")}
          </button>
          <button
            type="button"
            className={ui.buttonSecondary}
            disabled={busy}
            data-testid="delete-cancel"
            onClick={() => {
              setConfirming(false);
              triggerRef.current?.focus();
            }}
          >
            {t("deleteData.cancel")}
          </button>
        </div>
        <p id={statusId} role="status" className="text-sm">
          {busy ? t("deleteData.deleting") : ""}
        </p>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-2">
      <button
        type="button"
        ref={triggerRef}
        className={`${ui.buttonSecondary} self-start`}
        data-testid="delete-data"
        onClick={() => {
          setConfirming(true);
        }}
      >
        {t("deleteData.button")}
      </button>
      <p className={ui.hint}>{t("deleteData.hint")}</p>
      {error === undefined ? null : <ApiErrorAlert error={error} />}
    </div>
  );
}
