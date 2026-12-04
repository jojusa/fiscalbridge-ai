import type { Metadata } from "next";
import { ImportScreen } from "../../../components/import/import-screen";
import { t } from "../../../i18n/t";

export const metadata: Metadata = { title: t("import.bank.title") };

export default function BankImportPage() {
  return <ImportScreen source="bank" />;
}
