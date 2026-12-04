"use client";

// Bank or ledger CSV import (Requirements 5.2, 5.3, 5.5, 5.6, 5.17, 12.6).
//
// 1. The user picks a CSV (or the sample file). The browser only reads the
//    file to send it: POST /api/imports/propose returns the header, the
//    proposed Import_Profile and Column_Mapping. No amount is parsed here.
// 2. The user edits the Column_Mapping, Format_Profile, Amount_Layout,
//    Sign_Convention, zero-amount policy, default currency and
//    Account_Scope_ID. Changing the delimiter re-reads the header.
// 3. POST /api/imports imports the file with that profile and returns the
//    Import_Result, shown with its Row_Errors and warnings. The chosen import is
//    remembered for the run on /configure (`workspace-store.ts`).

import {
  AMOUNT_LAYOUTS,
  ImportProfileSchema,
  ImportResultSchema,
  ZERO_AMOUNT_POLICIES,
  validate,
  type FormatProfile,
  type ImportProfile,
  type ImportResult,
  type MovementSource,
  type ZeroAmountPolicy,
} from "@fiscalbridge/financial-contracts";
import Link from "next/link";
import { useId, useState, type SyntheticEvent } from "react";
import { clientFailure, postForm, type ApiFailure } from "../../client/api";
import { saveImportRef } from "../../client/workspace-store";
import {
  MAPPING_FIELDS,
  layoutColumns,
  signDraftOf,
  signFor,
  withMapping,
  type MappingField,
  type SignDraft,
} from "../../forms/import-profile";
import { fieldDomId, issuesAt, type FieldIssue } from "../../forms/issues";
import { t, type MessageKey } from "../../i18n/t";
import { ApiErrorAlert } from "../api-error-alert";
import { FieldIssues, describedBy } from "../field-issues";
import { ui } from "../ui";
import { ImportResultSummary } from "./import-result-summary";

const DELIMITERS: readonly { readonly value: FormatProfile["delimiter"]; readonly labelKey: MessageKey }[] = [
  { value: ",", labelKey: "import.format.delimiter.comma" },
  { value: ";", labelKey: "import.format.delimiter.semicolon" },
  { value: "\t", labelKey: "import.format.delimiter.tab" },
];
const DECIMALS: readonly { readonly value: FormatProfile["decimal"]; readonly labelKey: MessageKey }[] = [
  { value: ".", labelKey: "import.format.separator.dot" },
  { value: ",", labelKey: "import.format.separator.comma" },
];
const THOUSANDS: readonly { readonly value: FormatProfile["thousands"]; readonly labelKey: MessageKey }[] = [
  { value: "", labelKey: "import.format.separator.none" },
  { value: ".", labelKey: "import.format.separator.dot" },
  { value: ",", labelKey: "import.format.separator.comma" },
  { value: " ", labelKey: "import.format.separator.space" },
];
const DATE_FORMATS: readonly FormatProfile["dateFormat"][] = ["YYYY-MM-DD", "DD/MM/YYYY", "MM/DD/YYYY"];

interface ProposalBody {
  readonly header: readonly string[];
  readonly dataRowCount: number;
  readonly profile: unknown;
}

interface ImportBody {
  readonly importId: string;
  readonly created: boolean;
  readonly importResult: unknown;
}

interface ImportOutcome {
  readonly importId: string;
  readonly created: boolean;
  readonly result: ImportResult;
}

export interface ImportWizardProps {
  readonly source: MovementSource;
  /** Currency_Table codes, ascending. */
  readonly currencies: readonly string[];
  /** Same-origin path of the sample CSV for this source. */
  readonly samplePath: string;
}

export function ImportWizard({ source, currencies, samplePath }: ImportWizardProps) {
  const baseId = useId();
  const id = (path: string): string => `${baseId}-${fieldDomId(path)}`;

  const [file, setFile] = useState<File | null>(null);
  const [header, setHeader] = useState<readonly string[]>([]);
  const [dataRowCount, setDataRowCount] = useState(0);
  const [profile, setProfile] = useState<ImportProfile | null>(null);
  const [sign, setSign] = useState<SignDraft>(() => signDraftOf({}, source));
  const [accountScopeId, setAccountScopeId] = useState("");
  const [busy, setBusy] = useState<"reading" | "proposing" | "importing" | null>(null);
  const [error, setError] = useState<ApiFailure | undefined>(undefined);
  const [outcome, setOutcome] = useState<ImportOutcome | null>(null);

  const issues: readonly FieldIssue[] = error?.issues ?? [];
  const issuesFor = (path: string): FieldIssue[] => issuesAt(issues, path);

  /** Reads the header and the proposed profile; `keepEdits` keeps the user's settings except the delimiter-dependent ones. */
  async function propose(selected: File, delimiter: FormatProfile["delimiter"] | undefined, keepEdits: boolean): Promise<void> {
    setBusy("proposing");
    setError(undefined);
    const form = new FormData();
    form.append("file", selected);
    form.append("source", source);
    if (delimiter !== undefined) form.append("delimiter", delimiter);
    const answer = await postForm<ProposalBody>("/api/imports/propose", form);
    setBusy(null);
    if (!answer.ok) {
      setError(answer.error);
      return;
    }
    const proposed = validate(ImportProfileSchema, answer.body.profile);
    if (!proposed.ok || !Array.isArray(answer.body.header)) {
      setError(clientFailure("RESPONSE_INVALID"));
      return;
    }
    const next = proposed.value;
    setHeader(answer.body.header);
    setDataRowCount(answer.body.dataRowCount);
    if (keepEdits && profile !== null) {
      setProfile({ ...profile, format: { ...profile.format, delimiter: next.format.delimiter }, mapping: next.mapping });
    } else {
      setProfile(next);
      setSign(signDraftOf(next.sign, source));
      setAccountScopeId(next.defaultAccountScopeId);
    }
  }

  function chooseFile(selected: File | null): void {
    setFile(selected);
    setOutcome(null);
    setError(undefined);
    if (selected === null) {
      setProfile(null);
      setHeader([]);
      return;
    }
    void propose(selected, undefined, false);
  }

  async function loadSample(): Promise<void> {
    setBusy("reading");
    setError(undefined);
    try {
      const response = await fetch(samplePath, { cache: "no-store" });
      if (!response.ok) throw new Error("sample unavailable");
      const blob = await response.blob();
      const name = samplePath.slice(samplePath.lastIndexOf("/") + 1);
      setBusy(null);
      chooseFile(new File([blob], name, { type: "text/csv" }));
    } catch {
      setBusy(null);
      setError(clientFailure("NETWORK_ERROR"));
    }
  }

  function updateProfile(change: Partial<ImportProfile>): void {
    if (profile !== null) setProfile({ ...profile, ...change });
    setOutcome(null);
  }

  function updateFormat(change: Partial<FormatProfile>): void {
    if (profile !== null) updateProfile({ format: { ...profile.format, ...change } });
  }

  function updateMapping(field: MappingField, columnName: string): void {
    if (profile === null) return;
    updateProfile({ mapping: withMapping(profile.mapping, field, columnName) });
  }

  async function submit(event: SyntheticEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (file === null || profile === null) return;
    const scope = accountScopeId.trim();
    const chosen: ImportProfile = { ...profile, sign: signFor(profile.layout, sign), defaultAccountScopeId: scope };
    const form = new FormData();
    form.append("file", file);
    form.append("source", source);
    form.append("profile", JSON.stringify(chosen));
    form.append("accountScopeId", scope);
    setBusy("importing");
    setError(undefined);
    setOutcome(null);
    const answer = await postForm<ImportBody>("/api/imports", form);
    setBusy(null);
    if (!answer.ok) {
      setError(answer.error);
      return;
    }
    const result = validate(ImportResultSchema, answer.body.importResult);
    if (!result.ok || typeof answer.body.importId !== "string") {
      setError(clientFailure("RESPONSE_INVALID"));
      return;
    }
    setOutcome({ importId: answer.body.importId, created: answer.body.created, result: result.value });
    saveImportRef({
      importId: answer.body.importId,
      source,
      fileName: file.name.slice(0, 260),
      accountScopeId: result.value.accountScopeId,
      totalRows: result.value.totalRows,
      acceptedRows: result.value.acceptedRows,
      rejectedRows: result.value.rejectedRows,
    });
  }

  const required = profile === null ? [] : ["date", ...layoutColumns(profile.layout)];
  const disabled = busy !== null;

  /** Props shared by the inputs bound to an issue path. */
  const bind = (path: string, hint?: string) => {
    const fieldIssues = issuesFor(path);
    return {
      id: id(path),
      "aria-invalid": fieldIssues.length > 0 ? true : undefined,
      "aria-describedby": describedBy(hint, `${id(path)}-issues`, fieldIssues),
    } as const;
  };
  const issuesOf = (path: string) => <FieldIssues id={`${id(path)}-issues`} issues={issuesFor(path)} />;

  return (
    <div className="flex flex-col gap-6">
      <section aria-labelledby={`${baseId}-file-title`} className={`${ui.card} flex flex-col gap-4`}>
        <h2 id={`${baseId}-file-title`} className={ui.sectionTitle}>
          {t("import.file.title")}
        </h2>
        <div className="flex flex-col gap-1">
          <label htmlFor={id("body.file")} className={ui.label}>
            {t("import.file.label")}
          </label>
          <input
            {...bind("body.file", `${baseId}-file-hint`)}
            type="file"
            accept=".csv,text/csv,text/plain"
            className={`${ui.input} file:mr-3 file:rounded-fb-sm file:border-0 file:bg-fb-slate-100 file:px-3 file:py-1 file:font-medium`}
            disabled={disabled}
            data-testid="import-file"
            onChange={(event) => {
              chooseFile(event.currentTarget.files?.[0] ?? null);
            }}
          />
          <p id={`${baseId}-file-hint`} className={ui.hint}>
            {t("import.file.hint")}
          </p>
          {issuesOf("body.file")}
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            className={ui.buttonSecondary}
            disabled={disabled}
            onClick={() => {
              void loadSample();
            }}
          >
            {t("import.file.useSample")}
          </button>
          <a href={samplePath} download className={ui.link}>
            {t("import.file.downloadSample")}
          </a>
        </div>
        <p role="status" className="text-sm text-fb-muted">
          {busy === "reading" || busy === "proposing"
            ? t("import.file.reading")
            : file !== null && profile !== null
              ? t("import.file.detected", { name: file.name, columns: header.length, rows: dataRowCount })
              : ""}
        </p>
      </section>

      {error === undefined ? null : <ApiErrorAlert error={error} />}

      {profile === null || file === null ? null : (
        <form
          noValidate
          aria-labelledby={`${baseId}-profile-title`}
          className={`${ui.card} flex flex-col gap-6`}
          onSubmit={(event) => {
            void submit(event);
          }}
        >
          <h2 id={`${baseId}-profile-title`} className={ui.sectionTitle}>
            {t("import.profile.title")}
          </h2>
          <p className={ui.lead}>{t("import.profile.lead")}</p>

          <fieldset className="flex flex-col gap-3">
            <legend className="mb-2 font-semibold text-fb-ink">{t("import.format.legend")}</legend>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="flex flex-col gap-1">
                <label htmlFor={id("body.profile.format.delimiter")} className={ui.label}>
                  {t("import.format.delimiter")}
                </label>
                <select
                  {...bind("body.profile.format.delimiter")}
                  className={ui.input}
                  value={profile.format.delimiter}
                  disabled={disabled}
                  onChange={(event) => {
                    const delimiter = DELIMITERS.find((item) => item.value === event.currentTarget.value)?.value;
                    if (delimiter !== undefined) void propose(file, delimiter, true);
                  }}
                >
                  {DELIMITERS.map((item) => (
                    <option key={item.labelKey} value={item.value}>
                      {t(item.labelKey)}
                    </option>
                  ))}
                </select>
                {issuesOf("body.profile.format.delimiter")}
              </div>
              <div className="flex flex-col gap-1">
                <label htmlFor={id("body.profile.format.dateFormat")} className={ui.label}>
                  {t("import.format.dateFormat")}
                </label>
                <select
                  {...bind("body.profile.format.dateFormat")}
                  className={ui.input}
                  value={profile.format.dateFormat}
                  disabled={disabled}
                  onChange={(event) => {
                    const dateFormat = DATE_FORMATS.find((item) => item === event.currentTarget.value);
                    if (dateFormat !== undefined) updateFormat({ dateFormat });
                  }}
                >
                  {DATE_FORMATS.map((format) => (
                    <option key={format} value={format}>
                      {format}
                    </option>
                  ))}
                </select>
                {issuesOf("body.profile.format.dateFormat")}
              </div>
              <div className="flex flex-col gap-1">
                <label htmlFor={id("body.profile.format.decimal")} className={ui.label}>
                  {t("import.format.decimal")}
                </label>
                <select
                  {...bind("body.profile.format.decimal")}
                  className={ui.input}
                  value={profile.format.decimal}
                  disabled={disabled}
                  onChange={(event) => {
                    const decimal = DECIMALS.find((item) => item.value === event.currentTarget.value)?.value;
                    if (decimal !== undefined) updateFormat({ decimal });
                  }}
                >
                  {DECIMALS.map((item) => (
                    <option key={item.labelKey} value={item.value}>
                      {t(item.labelKey)}
                    </option>
                  ))}
                </select>
                {issuesOf("body.profile.format.decimal")}
              </div>
              <div className="flex flex-col gap-1">
                <label htmlFor={id("body.profile.format.thousands")} className={ui.label}>
                  {t("import.format.thousands")}
                </label>
                <select
                  {...bind("body.profile.format.thousands")}
                  className={ui.input}
                  value={profile.format.thousands}
                  disabled={disabled}
                  onChange={(event) => {
                    const thousands = THOUSANDS.find((item) => item.value === event.currentTarget.value)?.value;
                    if (thousands !== undefined) updateFormat({ thousands });
                  }}
                >
                  {THOUSANDS.map((item) => (
                    <option key={item.labelKey} value={item.value}>
                      {t(item.labelKey)}
                    </option>
                  ))}
                </select>
                {issuesOf("body.profile.format.thousands")}
              </div>
            </div>
          </fieldset>

          <fieldset className="flex flex-col gap-3">
            <legend className="mb-2 font-semibold text-fb-ink">{t("import.layout.legend")}</legend>
            <div className="flex flex-col gap-1">
              <label htmlFor={id("body.profile.layout")} className={ui.label}>
                {t("import.layout.label")}
              </label>
              <select
                {...bind("body.profile.layout", `${baseId}-layout-hint`)}
                className={ui.input}
                value={profile.layout}
                disabled={disabled}
                data-testid="import-layout"
                onChange={(event) => {
                  const layout = AMOUNT_LAYOUTS.find((item) => item === event.currentTarget.value);
                  if (layout !== undefined) updateProfile({ layout });
                }}
              >
                {AMOUNT_LAYOUTS.map((layout) => (
                  <option key={layout} value={layout}>
                    {t(`import.layout.${layout}`)}
                  </option>
                ))}
              </select>
              <p id={`${baseId}-layout-hint`} className={ui.hint}>
                {t(`import.layout.${profile.layout}.hint`)}
              </p>
              {issuesOf("body.profile.layout")}
            </div>

            {profile.layout === "Signed_Column" ? (
              <div className="flex items-center gap-2">
                <input
                  {...bind("body.profile.sign.invertSign")}
                  type="checkbox"
                  className={ui.checkbox}
                  checked={sign.invertSign}
                  disabled={disabled}
                  onChange={(event) => {
                    setSign({ ...sign, invertSign: event.currentTarget.checked });
                  }}
                />
                <label htmlFor={id("body.profile.sign.invertSign")} className={ui.label}>
                  {t("import.sign.invertSign")}
                </label>
              </div>
            ) : null}

            {profile.layout === "Debit_Credit_Columns" ? (
              <div className="flex flex-col gap-1">
                <label htmlFor={id("body.profile.sign.inflowColumn")} className={ui.label}>
                  {t("import.sign.inflowColumn")}
                </label>
                <select
                  {...bind("body.profile.sign.inflowColumn")}
                  className={ui.input}
                  value={sign.inflowColumn}
                  disabled={disabled}
                  onChange={(event) => {
                    setSign({ ...sign, inflowColumn: event.currentTarget.value === "credit" ? "credit" : "debit" });
                  }}
                >
                  <option value="debit">{t("import.sign.debit")}</option>
                  <option value="credit">{t("import.sign.credit")}</option>
                </select>
                {issuesOf("body.profile.sign.inflowColumn")}
              </div>
            ) : null}

            {profile.layout === "Absolute_With_Type" ? (
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="flex flex-col gap-1">
                  <label htmlFor={id("body.profile.sign.inflowTypeValues")} className={ui.label}>
                    {t("import.sign.inflowTypes")}
                  </label>
                  <input
                    {...bind("body.profile.sign.inflowTypeValues", `${baseId}-types-hint`)}
                    type="text"
                    className={ui.input}
                    value={sign.inflowTypes}
                    disabled={disabled}
                    onChange={(event) => {
                      setSign({ ...sign, inflowTypes: event.currentTarget.value });
                    }}
                  />
                  {issuesOf("body.profile.sign.inflowTypeValues")}
                </div>
                <div className="flex flex-col gap-1">
                  <label htmlFor={id("body.profile.sign.outflowTypeValues")} className={ui.label}>
                    {t("import.sign.outflowTypes")}
                  </label>
                  <input
                    {...bind("body.profile.sign.outflowTypeValues", `${baseId}-types-hint`)}
                    type="text"
                    className={ui.input}
                    value={sign.outflowTypes}
                    disabled={disabled}
                    onChange={(event) => {
                      setSign({ ...sign, outflowTypes: event.currentTarget.value });
                    }}
                  />
                  {issuesOf("body.profile.sign.outflowTypeValues")}
                </div>
                <p id={`${baseId}-types-hint`} className={`${ui.hint} sm:col-span-2`}>
                  {t("import.sign.typesHint")}
                </p>
              </div>
            ) : null}

            <div className="flex flex-col gap-1">
              <label htmlFor={id("body.profile.zeroAmountPolicy")} className={ui.label}>
                {t("import.zeroPolicy.label")}
              </label>
              <select
                {...bind("body.profile.zeroAmountPolicy", `${baseId}-zero-hint`)}
                className={ui.input}
                value={profile.zeroAmountPolicy}
                disabled={disabled}
                onChange={(event) => {
                  const policy: ZeroAmountPolicy | undefined = ZERO_AMOUNT_POLICIES.find((item) => item === event.currentTarget.value);
                  if (policy !== undefined) updateProfile({ zeroAmountPolicy: policy });
                }}
              >
                {ZERO_AMOUNT_POLICIES.map((policy) => (
                  <option key={policy} value={policy}>
                    {t(`import.zeroPolicy.${policy}`)}
                  </option>
                ))}
              </select>
              <p id={`${baseId}-zero-hint`} className={ui.hint}>
                {t("import.zeroPolicy.hint")}
              </p>
              {issuesOf("body.profile.zeroAmountPolicy")}
            </div>
          </fieldset>

          <fieldset className="flex flex-col gap-3">
            <legend className="mb-2 font-semibold text-fb-ink">{t("import.mapping.legend")}</legend>
            <p id={`${baseId}-mapping-hint`} className={ui.hint}>
              {t("import.mapping.hint")}
            </p>
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {MAPPING_FIELDS.map((field) => {
                const path = `body.profile.mapping.${field}`;
                return (
                  <div key={field} className="flex flex-col gap-1">
                    <label htmlFor={id(path)} className={ui.label}>
                      {t(`import.mapping.${field}`)}
                      {required.includes(field) ? <span className="text-fb-muted"> {t("import.mapping.required")}</span> : null}
                    </label>
                    <select
                      {...bind(path, `${baseId}-mapping-hint`)}
                      className={ui.input}
                      value={profile.mapping[field] ?? ""}
                      disabled={disabled}
                      data-testid={`mapping-${field}`}
                      onChange={(event) => {
                        updateMapping(field, event.currentTarget.value);
                      }}
                    >
                      <option value="">{t("import.mapping.none")}</option>
                      {header.map((name, index) => (
                        <option key={`${name}-${String(index)}`} value={name}>
                          {name}
                        </option>
                      ))}
                    </select>
                    {issuesOf(path)}
                  </div>
                );
              })}
            </div>
          </fieldset>

          <fieldset className="flex flex-col gap-3">
            <legend className="mb-2 font-semibold text-fb-ink">{t("import.account.legend")}</legend>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="flex flex-col gap-1">
                <label htmlFor={id("body.profile.defaultCurrency")} className={ui.label}>
                  {t("import.account.currency")}
                </label>
                <select
                  {...bind("body.profile.defaultCurrency", `${baseId}-currency-hint`)}
                  className={ui.input}
                  value={profile.defaultCurrency}
                  disabled={disabled}
                  onChange={(event) => {
                    updateProfile({ defaultCurrency: event.currentTarget.value });
                  }}
                >
                  {currencies.map((code) => (
                    <option key={code} value={code}>
                      {code}
                    </option>
                  ))}
                </select>
                <p id={`${baseId}-currency-hint`} className={ui.hint}>
                  {t("import.account.currencyHint")}
                </p>
                {issuesOf("body.profile.defaultCurrency")}
              </div>
              <div className="flex flex-col gap-1">
                <label htmlFor={id("body.accountScopeId")} className={ui.label}>
                  {t("import.account.scope")}
                </label>
                <input
                  {...bind("body.accountScopeId", `${baseId}-scope-hint`)}
                  type="text"
                  className={ui.input}
                  value={accountScopeId}
                  maxLength={64}
                  autoComplete="off"
                  spellCheck={false}
                  disabled={disabled}
                  data-testid="import-account-scope"
                  onChange={(event) => {
                    setAccountScopeId(event.currentTarget.value);
                    setOutcome(null);
                  }}
                />
                <p id={`${baseId}-scope-hint`} className={ui.hint}>
                  {t("import.account.scopeHint")}
                </p>
                {issuesOf("body.accountScopeId")}
                {issuesOf("body.profile.defaultAccountScopeId")}
              </div>
            </div>
          </fieldset>

          <div className="flex flex-wrap items-center gap-3">
            <button type="submit" className={ui.buttonPrimary} disabled={disabled} data-testid="import-submit">
              {busy === "importing" ? t("import.submitting") : t(source === "bank" ? "import.submit.bank" : "import.submit.ledger")}
            </button>
            <p role="status" className="text-sm text-fb-muted">
              {busy === "importing" ? t("import.submittingStatus") : ""}
            </p>
          </div>
        </form>
      )}

      {outcome === null ? null : (
        <>
          <ImportResultSummary importId={outcome.importId} created={outcome.created} result={outcome.result} />
          <div className="flex flex-wrap gap-3">
            {source === "bank" ? (
              <Link href="/import/ledger" className={ui.buttonPrimary}>
                {t("import.next.ledger")}
              </Link>
            ) : (
              <Link href="/configure" className={ui.buttonPrimary}>
                {t("import.next.configure")}
              </Link>
            )}
          </div>
        </>
      )}
    </div>
  );
}
