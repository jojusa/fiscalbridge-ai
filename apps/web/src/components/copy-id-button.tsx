"use client";

// Copy button of an identifier chip (FB-UX-01). Tables show a short form of
// each long ID; this button puts the full value on the clipboard. The result is
// announced in a polite live region, so keyboard and screen reader users get
// the same feedback as mouse users. Only the clipboard is touched: nothing is
// sent anywhere and no state of the run changes.

import { useEffect, useRef, useState } from "react";
import { t } from "../i18n/t";
import { Icon } from "./icons";

export interface CopyIdButtonProps {
  /** The full identifier that is copied. */
  readonly value: string;
  /** Accessible name, for example "Copy movement ID 3fa91c…7f2a". */
  readonly label: string;
}

type CopyState = "idle" | "copied" | "failed";

const FEEDBACK_MS = 2_000;

export function CopyIdButton({ value, label }: CopyIdButtonProps) {
  const [state, setState] = useState<CopyState>("idle");
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(
    () => () => {
      clearTimeout(timer.current);
    },
    [],
  );

  async function copy(): Promise<void> {
    let next: CopyState = "copied";
    try {
      await navigator.clipboard.writeText(value);
    } catch {
      next = "failed";
    }
    setState(next);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      setState("idle");
    }, FEEDBACK_MS);
  }

  return (
    <>
      <button
        type="button"
        className="inline-flex size-6 shrink-0 items-center justify-center rounded-fb-sm text-fb-muted hover:bg-fb-slate-100 hover:text-fb-ink"
        aria-label={label}
        title={label}
        data-testid="copy-id"
        onClick={() => {
          void copy();
        }}
      >
        <Icon name={state === "copied" ? "check" : "copy"} />
      </button>
      <span role="status" className="sr-only">
        {state === "copied" ? t("id.copied") : state === "failed" ? t("id.copyFailed") : ""}
      </span>
    </>
  );
}
