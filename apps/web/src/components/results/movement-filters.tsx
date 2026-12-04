// Search, filter and sort form of the movement table (Requirement 11.6).
//
// A plain GET form: submitting navigates to the same screen with the fields
// as URL parameters, so it works without client JavaScript and with the
// keyboard only. Blank fields are ignored by the parser, the page resets to 1
// on every submit, and parameters of other tables on the screen are kept as
// hidden inputs. Values are validated on the server with the Application_Layer
// schema; invalid input is reported inline (QueryIssues).

import { ANOMALY_TYPES, DIRECTIONS, MOVEMENT_SOURCES, type MovementStatus } from "@fiscalbridge/financial-contracts";
import { MAX_SEARCH_LENGTH, MOVEMENT_SORT_FIELDS, SORT_DIRECTIONS } from "@fiscalbridge/reconciliation-application";
import Link from "next/link";
import { tableHref, type ParamValues } from "../../forms/table-query";
import { t, type MessageKey } from "../../i18n/t";
import { ui } from "../ui";

export interface MovementFiltersProps {
  readonly basePath: string;
  /** Current URL values of the whole screen. */
  readonly values: ParamValues;
  /** Values of other tables, kept as hidden inputs. */
  readonly preserved: ParamValues;
  /** Statuses offered by the status filter; omitted when the screen fixes the statuses (pending). */
  readonly statusOptions?: readonly MovementStatus[];
  /** Currency_Codes of the Currency_Table. */
  readonly currencies: readonly string[];
  /** DOM id prefix (unique per screen). */
  readonly idPrefix: string;
}

function first(values: ParamValues, param: string): string {
  return (Object.hasOwn(values, param) ? values[param]?.[0] : undefined) ?? "";
}

function has(values: ParamValues, param: string, value: string): boolean {
  return Object.hasOwn(values, param) && (values[param]?.includes(value) ?? false);
}

/** Fields inside the collapsible panel; the panel opens when one of them is in use. */
const ADVANCED_PARAMS = ["source", "direction", "currency", "dateFrom", "dateTo", "amountMin", "amountMax", "statuses", "anomalyTypes"] as const;

const SORT_LABELS: Readonly<Record<(typeof MOVEMENT_SORT_FIELDS)[number], MessageKey>> = {
  date: "table.col.date",
  amount: "table.col.amount",
  movementId: "table.col.movementId",
  reference: "table.col.reference",
  description: "table.col.description",
  status: "table.col.status",
  source: "table.col.source",
};

export function MovementFilters({ basePath, values, preserved, statusOptions, currencies, idPrefix }: MovementFiltersProps) {
  const id = (name: string): string => `${idPrefix}-${name}`;
  const activeAdvanced = ADVANCED_PARAMS.filter((param) => first(values, param) !== "").length;
  return (
    <form method="get" action={basePath} role="search" aria-label={t("filters.label")} className={`${ui.card} flex flex-col gap-4`}>
      {Object.entries(preserved).map(([param, items]) => (
        <input key={param} type="hidden" name={param} value={items.join(",")} />
      ))}

      <div className="flex flex-wrap items-end gap-3">
        <div className="flex min-w-60 flex-1 flex-col gap-1">
          <label htmlFor={id("search")} className={ui.label}>
            {t("filters.search")}
          </label>
          <input
            id={id("search")}
            name="search"
            type="search"
            maxLength={MAX_SEARCH_LENGTH}
            defaultValue={first(values, "search")}
            aria-describedby={id("search-hint")}
            className={ui.input}
          />
        </div>
        <button type="submit" className={ui.buttonPrimary}>
          {t("filters.apply")}
        </button>
        <Link prefetch={false} href={tableHref(basePath, preserved)} className={`${ui.link} py-2`}>
          {t("table.clearFilters")}
        </Link>
      </div>
      <p id={id("search-hint")} className={`${ui.hint} -mt-2`}>
        {t("filters.searchHint")}
      </p>

      {/* Closed fields are still submitted with the form. The panel starts open when a field inside it is in use. */}
      <details open={activeAdvanced > 0} className="rounded-fb-md border border-fb-border">
        <summary className="cursor-pointer rounded-fb-md px-3 py-2 text-sm font-medium text-fb-text hover:bg-fb-slate-50">
          {activeAdvanced > 0 ? t("filters.moreActive", { count: activeAdvanced }) : t("filters.more")}
        </summary>
        <div className="flex flex-col gap-4 border-t border-fb-border p-3">
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div className="flex flex-col gap-1">
              <label htmlFor={id("source")} className={ui.label}>
                {t("filters.source")}
              </label>
              <select id={id("source")} name="source" defaultValue={first(values, "source")} className={ui.input}>
                <option value="">{t("filters.any")}</option>
                {MOVEMENT_SOURCES.map((source) => (
                  <option key={source} value={source}>
                    {t(`source.${source}`)}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex flex-col gap-1">
              <label htmlFor={id("direction")} className={ui.label}>
                {t("filters.direction")}
              </label>
              <select id={id("direction")} name="direction" defaultValue={first(values, "direction")} className={ui.input}>
                <option value="">{t("filters.any")}</option>
                {DIRECTIONS.map((direction) => (
                  <option key={direction} value={direction}>
                    {t(`direction.${direction}`)}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex flex-col gap-1">
              <label htmlFor={id("currency")} className={ui.label}>
                {t("filters.currency")}
              </label>
              <select id={id("currency")} name="currency" defaultValue={first(values, "currency")} className={ui.input}>
                <option value="">{t("filters.any")}</option>
                {currencies.map((code) => (
                  <option key={code} value={code}>
                    {code}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex flex-col gap-1">
              <label htmlFor={id("sortBy")} className={ui.label}>
                {t("filters.sortBy")}
              </label>
              <div className="flex gap-2">
                <select id={id("sortBy")} name="sortBy" defaultValue={first(values, "sortBy") || "date"} className={ui.input}>
                  {MOVEMENT_SORT_FIELDS.map((field) => (
                    <option key={field} value={field}>
                      {t(SORT_LABELS[field])}
                    </option>
                  ))}
                </select>
                <select
                  name="sortDirection"
                  aria-label={t("filters.sortDirection")}
                  defaultValue={first(values, "sortDirection") || "asc"}
                  className={ui.input}
                >
                  {SORT_DIRECTIONS.map((direction) => (
                    <option key={direction} value={direction}>
                      {t(`filters.sort.${direction}`)}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <fieldset className="flex flex-col gap-2">
              <legend className={ui.label}>{t("filters.dateRange")}</legend>
              <div className="grid grid-cols-2 gap-2">
                <div className="flex min-w-0 flex-col gap-1">
                  <label htmlFor={id("dateFrom")} className={ui.hint}>
                    {t("filters.from")}
                  </label>
                  <input id={id("dateFrom")} name="dateFrom" type="date" defaultValue={first(values, "dateFrom")} className={ui.input} />
                </div>
                <div className="flex min-w-0 flex-col gap-1">
                  <label htmlFor={id("dateTo")} className={ui.hint}>
                    {t("filters.to")}
                  </label>
                  <input id={id("dateTo")} name="dateTo" type="date" defaultValue={first(values, "dateTo")} className={ui.input} />
                </div>
              </div>
            </fieldset>
            <fieldset className="flex flex-col gap-2" aria-describedby={id("amount-hint")}>
              <legend className={ui.label}>{t("filters.amountRange")}</legend>
              <div className="grid grid-cols-2 gap-2">
                <div className="flex min-w-0 flex-col gap-1">
                  <label htmlFor={id("amountMin")} className={ui.hint}>
                    {t("filters.min")}
                  </label>
                  <input
                    id={id("amountMin")}
                    name="amountMin"
                    type="text"
                    inputMode="decimal"
                    autoComplete="off"
                    maxLength={40}
                    defaultValue={first(values, "amountMin")}
                    className={`${ui.input} font-mono`}
                  />
                </div>
                <div className="flex min-w-0 flex-col gap-1">
                  <label htmlFor={id("amountMax")} className={ui.hint}>
                    {t("filters.max")}
                  </label>
                  <input
                    id={id("amountMax")}
                    name="amountMax"
                    type="text"
                    inputMode="decimal"
                    autoComplete="off"
                    maxLength={40}
                    defaultValue={first(values, "amountMax")}
                    className={`${ui.input} font-mono`}
                  />
                </div>
              </div>
              <p id={id("amount-hint")} className={ui.hint}>
                {t("filters.amountHint")}
              </p>
            </fieldset>
          </div>

          {statusOptions === undefined ? null : (
            <fieldset className="flex flex-col gap-2">
              <legend className={ui.label}>{t("filters.statuses")}</legend>
              <div className="flex flex-wrap gap-x-4 gap-y-2">
                {statusOptions.map((status) => (
                  <label key={status} className="inline-flex items-center gap-2 text-sm">
                    <input type="checkbox" name="statuses" value={status} defaultChecked={has(values, "statuses", status)} className={ui.checkbox} />
                    {t(`movementStatus.${status}`)}
                  </label>
                ))}
              </div>
            </fieldset>
          )}

          <fieldset className="flex flex-col gap-2">
            <legend className={ui.label}>{t("filters.anomalyTypes")}</legend>
            <div className="flex flex-wrap gap-x-4 gap-y-2">
              {ANOMALY_TYPES.map((type) => (
                <label key={type} className="inline-flex items-center gap-2 text-sm">
                  <input type="checkbox" name="anomalyTypes" value={type} defaultChecked={has(values, "anomalyTypes", type)} className={ui.checkbox} />
                  {t(`anomalyType.${type}`)}
                </label>
              ))}
            </div>
          </fieldset>

        </div>
      </details>
    </form>
  );
}
