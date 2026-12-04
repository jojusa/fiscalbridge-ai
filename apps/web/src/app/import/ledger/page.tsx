import type { Metadata } from "next";
import { ImportScreen } from "../../../components/import/import-screen";
import { t } from "../../../i18n/t";

export const metadata: Metadata = { title: t("import.ledger.title") };

export default function LedgerImportPage() {
  return <ImportScreen source="ledger" />;
}
