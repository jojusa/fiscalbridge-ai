"use client";

// "Try instant demo" (Requirement 12.5): POST /api/demo imports the sample
// files into the Demo_Session, reconciles them with the default Rule_Config
// and answers the run summary; the button then opens the dashboard. A repeated
// click returns the session's existing demo run (see API.md).

import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import { callApi, type ApiFailure } from "../client/api";
import { saveImportRef } from "../client/workspace-store";
import { t } from "../i18n/t";
import { ApiErrorAlert } from "./api-error-alert";
import { ui } from "./ui";

interface DemoResponse {
  readonly runId: string;
  readonly bankImportId: string;
  readonly ledgerImportId: string;
}

export interface TryDemoButtonProps {
  /** Larger accent button (landing hero). */
  readonly prominent?: boolean;
  /** Status text colors for a dark background (the landing hero). */
  readonly onDark?: boolean;
}

export function TryDemoButton({ prominent = false, onDark = false }: TryDemoButtonProps) {
  const router = useRouter();
  const statusId = useId();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiFailure | undefined>(undefined);

  async function start(): Promise<void> {
    setBusy(true);
    setError(undefined);
    const outcome = await callApi<DemoResponse>("/api/demo", { method: "POST" });
    if (!outcome.ok) {
      setError(outcome.error);
      setBusy(false);
      return;
    }
    // Remember the demo imports so /configure can re-run them with another Rule_Config.
    saveImportRef({ importId: outcome.body.bankImportId, source: "bank" });
    saveImportRef({ importId: outcome.body.ledgerImportId, source: "ledger" });
    // Stay busy until the dashboard replaces this page.
    router.push("/dashboard");
  }

  return (
    <div className="flex flex-col items-start gap-2">
      <button
        type="button"
        data-testid="try-demo"
        className={prominent ? ui.buttonAccent : ui.buttonPrimary}
        disabled={busy}
        aria-describedby={statusId}
        onClick={() => {
          void start();
        }}
      >
        {busy ? t("demo.loading") : t("landing.tryDemo")}
      </button>
      <p id={statusId} role="status" className={`text-sm ${onDark ? "text-fb-on-ink-muted" : "text-fb-muted"}`}>
        {busy ? t("demo.loadingStatus") : ""}
      </p>
      {error === undefined ? null : <ApiErrorAlert error={error} />}
    </div>
  );
}
