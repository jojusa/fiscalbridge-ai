// Server part of the bank and ledger import screens (Requirements 5.2, 11.1,
// 12.6): heading, the default profile summary and the client import wizard.

import type { MovementSource } from "@fiscalbridge/financial-contracts";
import Link from "next/link";
import { t } from "../../i18n/t";
import { getAppContainer } from "../../server/composition";
import { ui } from "../ui";
import { ImportWizard } from "./import-wizard";

export interface ImportScreenProps {
  readonly source: MovementSource;
}

export function ImportScreen({ source }: ImportScreenProps) {
  const { currencyTable } = getAppContainer();
  const bank = source === "bank";
  return (
    <div className="flex flex-col gap-6">
      <header className="flex flex-col gap-2">
        <p className="text-sm font-semibold text-fb-accent-strong">{t(bank ? "import.bank.step" : "import.ledger.step")}</p>
        <h1 className={ui.pageTitle}>{t(bank ? "import.bank.title" : "import.ledger.title")}</h1>
        <p className={ui.lead}>{t(bank ? "import.bank.lead" : "import.ledger.lead")}</p>
        <p className="text-sm text-fb-muted">
          {t("import.otherSource")}{" "}
          <Link href={bank ? "/import/ledger" : "/import/bank"} className={ui.link}>
            {t(bank ? "nav.importLedger" : "nav.importBank")}
          </Link>
        </p>
      </header>
      <ImportWizard source={source} currencies={currencyTable.codes} samplePath={`/samples/${source}.csv`} />
    </div>
  );
}
