"use client";

// Rule_Config editor and run action (Requirements 6.12, 6.13, 6.21, 11.8).
//
// The form edits a text draft (`forms/rule-config-draft.ts`); amounts stay
// decimal strings. "Validate and save" sends the draft to
// POST /api/config/validate, which converts amounts to Minor_Units on the
// server and returns either the Rule_Config or issues with field paths, shown
// next to each field. "Run reconciliation" validates the same way, then sends
// the Rule_Config with the bank and ledger import IDs chosen on the import
// screens to POST /api/runs (fresh Idempotency_Key per click) and opens the
// dashboard. The draft is kept in sessionStorage so it survives navigation.

import type { ImportRef } from "../../client/workspace-store";
import { RULE_IDS, type MovementSource, type RuleId } from "@fiscalbridge/financial-contracts";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useId, useState, type SyntheticEvent } from "react";
import { newIdempotencyKey, postJson, type ApiFailure } from "../../client/api";
import { WORKSPACE_EVENT, clearRuleConfigDraft, loadImportRef, loadRuleConfigDraft, saveRuleConfigDraft } from "../../client/workspace-store";
import { fieldDomId, issuesAt, type FieldIssue } from "../../forms/issues";
import { RuleConfigDraftSchema, type CurrencyDraftField, type RuleConfigDraft } from "../../forms/rule-config-draft";
import { t } from "../../i18n/t";
import { ApiErrorAlert } from "../api-error-alert";
import { FieldIssues, describedBy } from "../field-issues";
import { ui } from "../ui";

export interface CurrencyOption {
  readonly code: string;
  readonly scale: number;
}

export interface ConfigureScreenProps {
  /** Default Rule_Config as a draft (decimal strings at the Currency_Table Scale). */
  readonly defaults: RuleConfigDraft;
  readonly currencies: readonly CurrencyOption[];
}

interface ValidateBody {
  readonly ruleConfig: unknown;
  readonly draft: unknown;
}

interface RunBody {
  readonly runId: string;
}

type Refs = Readonly<Partial<Record<MovementSource, ImportRef>>>;

function loadRefs(): Refs {
  return { bank: loadImportRef("bank"), ledger: loadImportRef("ledger") };
}

const CURRENCY_FIELDS: readonly { readonly field: CurrencyDraftField; readonly decimal: boolean }[] = [
  { field: "amountDifferenceLimit", decimal: true },
  { field: "amountDifferenceLimitBps", decimal: false },
  { field: "feeMaxAmount", decimal: true },
];

export function ConfigureScreen({ defaults, currencies }: ConfigureScreenProps) {
  const router = useRouter();
  const baseId = useId();
  const id = (path: string): string => `${baseId}-${fieldDomId(path)}`;

  const [draft, setDraft] = useState<RuleConfigDraft>(defaults);
  const [issues, setIssues] = useState<readonly FieldIssue[]>([]);
  const [error, setError] = useState<ApiFailure | undefined>(undefined);
  const [runError, setRunError] = useState<ApiFailure | undefined>(undefined);
  const [status, setStatus] = useState<"" | "saved" | "reset">("");
  const [busy, setBusy] = useState<"validating" | "running" | null>(null);
  const [refs, setRefs] = useState<Refs>({});

  // Browser storage is read after hydration, so the server and first client render agree.
  useEffect(() => {
    const stored = loadRuleConfigDraft();
    if (stored !== undefined) setDraft(stored);
    setRefs(loadRefs());
    const reload = (): void => {
      setRefs(loadRefs());
    };
    window.addEventListener(WORKSPACE_EVENT, reload);
    window.addEventListener("storage", reload);
    return () => {
      window.removeEventListener(WORKSPACE_EVENT, reload);
      window.removeEventListener("storage", reload);
    };
  }, []);

  function change(next: RuleConfigDraft): void {
    setDraft(next);
    setStatus("");
    saveRuleConfigDraft(next);
  }

  function setCurrencyValue(field: CurrencyDraftField, code: string, value: string): void {
    change({ ...draft, [field]: { ...draft[field], [code]: value } });
  }

  function toggleRule(rule: RuleId, enabled: boolean): void {
    const rules = enabled ? [...draft.enabledRules, rule] : draft.enabledRules.filter((item) => item !== rule);
    // Keep the priority order R1 → R4.
    change({ ...draft, enabledRules: RULE_IDS.filter((item) => rules.includes(item)) });
  }

  /** Validates the draft on the server: the Rule_Config JSON form, or the failure (also shown in the form). */
  async function validateDraft(): Promise<{ readonly ruleConfig: unknown } | { readonly failure: ApiFailure }> {
    const answer = await postJson<ValidateBody>("/api/config/validate", draft);
    if (!answer.ok) {
      setError(answer.error);
      setIssues(answer.error.issues);
      return { failure: answer.error };
    }
    const normalized = RuleConfigDraftSchema.safeParse(answer.body.draft);
    if (normalized.success) {
      setDraft(normalized.data);
      saveRuleConfigDraft(normalized.data);
    }
    setError(undefined);
    setIssues([]);
    return { ruleConfig: answer.body.ruleConfig };
  }

  async function save(event: SyntheticEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setBusy("validating");
    setStatus("");
    const validated = await validateDraft();
    setBusy(null);
    if ("ruleConfig" in validated) setStatus("saved");
  }

  function reset(): void {
    clearRuleConfigDraft();
    setDraft(defaults);
    setIssues([]);
    setError(undefined);
    setStatus("reset");
  }

  async function run(): Promise<void> {
    const { bank, ledger } = refs;
    if (bank === undefined || ledger === undefined) return;
    setBusy("running");
    setRunError(undefined);
    const validated = await validateDraft();
    if ("failure" in validated) {
      setRunError(validated.failure);
      setBusy(null);
      return;
    }
    const answer = await postJson<RunBody>("/api/runs", {
      bankImportId: bank.importId,
      ledgerImportId: ledger.importId,
      ruleConfig: validated.ruleConfig,
      idempotencyKey: newIdempotencyKey(),
    });
    if (!answer.ok) {
      setRunError(answer.error);
      setBusy(null);
      return;
    }
    // Stay busy until the dashboard replaces this page.
    router.push("/dashboard");
  }

  const issuesFor = (path: string): FieldIssue[] => issuesAt(issues, path);
  const bind = (path: string, hint?: string) => {
    const fieldIssues = issuesFor(path);
    return {
      id: id(path),
      "aria-invalid": fieldIssues.length > 0 ? true : undefined,
      "aria-describedby": describedBy(hint, `${id(path)}-issues`, fieldIssues),
    } as const;
  };
  const issuesOf = (path: string) => <FieldIssues id={`${id(path)}-issues`} issues={issuesFor(path)} />;
  const disabled = busy !== null;
  const canRun = refs.bank !== undefined && refs.ledger !== undefined;

  return (
    <div className="flex flex-col gap-6">
      <form
        noValidate
        aria-labelledby={`${baseId}-form-title`}
        className={`${ui.card} flex flex-col gap-6`}
        onSubmit={(event) => {
          void save(event);
        }}
      >
        <h2 id={`${baseId}-form-title`} className={ui.sectionTitle}>
          {t("configure.form.title")}
        </h2>
        {error === undefined ? null : <ApiErrorAlert error={error} hint={t("configure.form.fixIssues")} />}

        <fieldset className="flex flex-col gap-3" aria-describedby={describedBy(undefined, `${id("body.enabledRules")}-issues`, issuesFor("body.enabledRules"))}>
          <legend className="mb-2 font-semibold text-fb-ink">{t("configure.rules.legend")}</legend>
          <ul className="grid gap-3 sm:grid-cols-2">
            {RULE_IDS.map((rule) => {
              const inputId = id(`body.enabledRules.${rule}`);
              return (
                <li key={rule} className="flex items-start gap-2 rounded-fb-md border border-fb-border p-3">
                  <input
                    id={inputId}
                    type="checkbox"
                    className={`${ui.checkbox} mt-1`}
                    checked={draft.enabledRules.includes(rule)}
                    disabled={disabled}
                    aria-describedby={`${inputId}-hint`}
                    data-testid={`rule-${rule}`}
                    onChange={(event) => {
                      toggleRule(rule, event.currentTarget.checked);
                    }}
                  />
                  <span className="flex flex-col gap-0.5">
                    <label htmlFor={inputId} className={ui.label}>
                      {t(`configure.rule.${rule}`)}
                    </label>
                    <span id={`${inputId}-hint`} className={ui.hint}>
                      {t(`configure.rule.${rule}.hint`)}
                    </span>
                  </span>
                </li>
              );
            })}
          </ul>
          {issuesOf("body.enabledRules")}
        </fieldset>

        <fieldset className="flex flex-col gap-3">
          <legend className="mb-2 font-semibold text-fb-ink">{t("configure.matching.legend")}</legend>
          <div className="grid gap-4 sm:grid-cols-3">
            <div className="flex flex-col gap-1">
              <label htmlFor={id("body.dateToleranceDays")} className={ui.label}>
                {t("configure.dateToleranceDays")}
              </label>
              <input
                {...bind("body.dateToleranceDays", `${baseId}-tolerance-hint`)}
                type="text"
                inputMode="numeric"
                className={ui.input}
                value={draft.dateToleranceDays}
                disabled={disabled}
                data-testid="date-tolerance"
                onChange={(event) => {
                  change({ ...draft, dateToleranceDays: event.currentTarget.value });
                }}
              />
              <p id={`${baseId}-tolerance-hint`} className={ui.hint}>
                {t("configure.dateToleranceDays.hint")}
              </p>
              {issuesOf("body.dateToleranceDays")}
            </div>
            <div className="flex flex-col gap-1">
              <label htmlFor={id("body.maxCandidatesPerMovement")} className={ui.label}>
                {t("configure.maxCandidates")}
              </label>
              <input
                {...bind("body.maxCandidatesPerMovement", `${baseId}-candidates-hint`)}
                type="text"
                inputMode="numeric"
                className={ui.input}
                value={draft.maxCandidatesPerMovement}
                disabled={disabled}
                onChange={(event) => {
                  change({ ...draft, maxCandidatesPerMovement: event.currentTarget.value });
                }}
              />
              <p id={`${baseId}-candidates-hint`} className={ui.hint}>
                {t("configure.maxCandidates.hint")}
              </p>
              {issuesOf("body.maxCandidatesPerMovement")}
            </div>
            <div className="flex flex-col gap-1">
              <label htmlFor={id("body.version")} className={ui.label}>
                {t("configure.version")}
              </label>
              <input
                {...bind("body.version", `${baseId}-version-hint`)}
                type="text"
                inputMode="numeric"
                className={ui.input}
                value={draft.version}
                disabled={disabled}
                onChange={(event) => {
                  change({ ...draft, version: event.currentTarget.value });
                }}
              />
              <p id={`${baseId}-version-hint`} className={ui.hint}>
                {t("configure.version.hint")}
              </p>
              {issuesOf("body.version")}
            </div>
          </div>
          <div className="flex items-start gap-2">
            <input
              {...bind("body.r3AutoAccept", `${baseId}-r3-hint`)}
              type="checkbox"
              className={`${ui.checkbox} mt-1`}
              checked={draft.r3AutoAccept}
              disabled={disabled}
              onChange={(event) => {
                change({ ...draft, r3AutoAccept: event.currentTarget.checked });
              }}
            />
            <span className="flex flex-col gap-0.5">
              <label htmlFor={id("body.r3AutoAccept")} className={ui.label}>
                {t("configure.r3AutoAccept")}
              </label>
              <span id={`${baseId}-r3-hint`} className={ui.hint}>
                {t("configure.r3AutoAccept.hint")}
              </span>
              {issuesOf("body.r3AutoAccept")}
            </span>
          </div>
          <div className="flex items-start gap-2">
            <input
              id={id("body.groupMatching")}
              type="checkbox"
              className={`${ui.checkbox} mt-1`}
              checked={false}
              disabled
              aria-describedby={`${baseId}-group-hint`}
              readOnly
            />
            <span className="flex flex-col gap-0.5">
              <label htmlFor={id("body.groupMatching")} className={ui.label}>
                {t("configure.groupMatching")}
              </label>
              <span id={`${baseId}-group-hint`} className={ui.hint}>
                {t("configure.groupMatching.hint")}
              </span>
            </span>
          </div>
        </fieldset>

        <fieldset className="flex flex-col gap-3">
          <legend className="mb-2 font-semibold text-fb-ink">{t("configure.currency.legend")}</legend>
          <p id={`${baseId}-currency-hint`} className={ui.hint}>
            {t("configure.currency.hint")}
          </p>
          <div className="grid gap-4 md:grid-cols-2">
            {currencies.map(({ code, scale }) => (
              <fieldset key={code} className="flex flex-col gap-3 rounded-fb-md border border-fb-border p-3" data-testid={`currency-${code}`}>
                <legend className="px-1 font-mono text-sm font-semibold text-fb-ink">
                  {t("configure.currency.title", { code, scale })}
                </legend>
                <div className="grid gap-3 sm:grid-cols-3">
                  {CURRENCY_FIELDS.map(({ field, decimal }) => {
                    const path = `body.${field}.${code}`;
                    return (
                      <div key={field} className="flex flex-col gap-1">
                        <label htmlFor={id(path)} className={ui.label}>
                          {t(`configure.currency.${field}`)}
                        </label>
                        <input
                          {...bind(path, `${baseId}-currency-hint`)}
                          type="text"
                          inputMode={decimal ? "decimal" : "numeric"}
                          autoComplete="off"
                          className={`${ui.input} fb-amount`}
                          value={draft[field][code] ?? ""}
                          disabled={disabled}
                          data-testid={`${field}-${code}`}
                          onChange={(event) => {
                            setCurrencyValue(field, code, event.currentTarget.value);
                          }}
                        />
                        {issuesOf(path)}
                      </div>
                    );
                  })}
                </div>
              </fieldset>
            ))}
          </div>
        </fieldset>

        <fieldset className="flex flex-col gap-1">
          <legend className="mb-2 font-semibold text-fb-ink">{t("configure.fees.legend")}</legend>
          <label htmlFor={id("body.feeKeywords")} className={ui.label}>
            {t("configure.feeKeywords")}
          </label>
          <textarea
            {...bind("body.feeKeywords", `${baseId}-fees-hint`)}
            className={`${ui.input} min-h-20 font-mono`}
            value={draft.feeKeywords}
            disabled={disabled}
            spellCheck={false}
            onChange={(event) => {
              change({ ...draft, feeKeywords: event.currentTarget.value });
            }}
          />
          <p id={`${baseId}-fees-hint`} className={ui.hint}>
            {t("configure.feeKeywords.hint")}
          </p>
          {issuesOf("body.feeKeywords")}
        </fieldset>

        <div className="flex flex-wrap items-center gap-3">
          <button type="submit" className={ui.buttonPrimary} disabled={disabled} data-testid="config-save">
            {busy === "validating" ? t("configure.saving") : t("configure.save")}
          </button>
          <button type="button" className={ui.buttonSecondary} disabled={disabled} onClick={reset}>
            {t("configure.reset")}
          </button>
          <p role="status" className="text-sm text-fb-muted" data-testid="config-status">
            {status === "saved" ? t("configure.saved") : status === "reset" ? t("configure.resetDone") : ""}
          </p>
        </div>
      </form>

      <section aria-labelledby={`${baseId}-run-title`} className={`${ui.card} flex flex-col gap-4`}>
        <h2 id={`${baseId}-run-title`} className={ui.sectionTitle}>
          {t("configure.run.title")}
        </h2>
        <p className={ui.lead}>{t("configure.run.lead")}</p>
        <ul className="grid gap-3 sm:grid-cols-2">
          {(["bank", "ledger"] as const).map((source) => {
            const ref = refs[source];
            return (
              <li key={source} className="flex flex-col gap-1 rounded-fb-md border border-fb-border p-3" data-testid={`run-import-${source}`}>
                <span className="text-sm font-semibold text-fb-ink">{t(source === "bank" ? "configure.run.bank" : "configure.run.ledger")}</span>
                {ref === undefined ? (
                  <span className="text-sm text-fb-muted">
                    {t("configure.run.missing")}{" "}
                    <Link href={`/import/${source}`} className={ui.link}>
                      {t(source === "bank" ? "nav.importBank" : "nav.importLedger")}
                    </Link>
                  </span>
                ) : (
                  <>
                    <span className="text-sm break-all">{ref.fileName ?? t("configure.run.sampleFile")}</span>
                    {ref.accountScopeId === undefined ? null : (
                      <span className="text-xs text-fb-muted">{t("configure.run.account", { account: ref.accountScopeId })}</span>
                    )}
                    {ref.totalRows === undefined || ref.acceptedRows === undefined ? null : (
                      <span className="text-xs text-fb-muted">{t("configure.run.rows", { accepted: ref.acceptedRows, total: ref.totalRows })}</span>
                    )}
                  </>
                )}
              </li>
            );
          })}
        </ul>
        {runError === undefined ? null : (
          <ApiErrorAlert
            error={runError}
            hint={
              runError.code === "NOT_FOUND"
                ? t("configure.run.importsGone")
                : runError.code === "VALIDATION_FAILED"
                  ? t("configure.run.fixConfig")
                  : undefined
            }
          />
        )}
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            className={ui.buttonPrimary}
            disabled={disabled || !canRun}
            aria-describedby={`${baseId}-run-status`}
            data-testid="run-reconciliation"
            onClick={() => {
              void run();
            }}
          >
            {busy === "running" ? t("configure.run.running") : t("configure.run.button")}
          </button>
          <p id={`${baseId}-run-status`} role="status" className="text-sm text-fb-muted">
            {busy === "running" ? t("configure.run.runningStatus") : canRun ? "" : t("configure.run.needImports")}
          </p>
        </div>
      </section>
    </div>
  );
}
