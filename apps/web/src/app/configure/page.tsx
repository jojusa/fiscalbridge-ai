// Reconciliation configuration screen (Requirements 11.1, 11.8): every
// Rule_Config field with inline validation issues, and the action that runs
// the reconciliation of the chosen bank and ledger imports.

import { createDefaultRuleConfig } from "@fiscalbridge/reconciliation-core";
import type { Metadata } from "next";
import { ConfigureScreen } from "../../components/configure/configure-screen";
import { ui } from "../../components/ui";
import { t } from "../../i18n/t";
import { getAppContainer } from "../../server/composition";
import { draftFromRuleConfig } from "../../server/api/rule-config-draft";

export const metadata: Metadata = { title: t("configure.title") };

export default function ConfigurePage() {
  const { currencyTable } = getAppContainer();
  const defaults = draftFromRuleConfig(createDefaultRuleConfig(currencyTable), currencyTable);
  const currencies = currencyTable.codes.map((code) => ({ code, scale: currencyTable.scales[code] ?? 0 }));
  return (
    <div className="flex flex-col gap-6">
      <header className="flex flex-col gap-2">
        <p className="text-sm font-semibold text-fb-accent-strong">{t("configure.step")}</p>
        <h1 className={ui.pageTitle}>{t("configure.title")}</h1>
        <p className={ui.lead}>{t("configure.lead")}</p>
      </header>
      <ConfigureScreen defaults={defaults} currencies={currencies} />
    </div>
  );
}
