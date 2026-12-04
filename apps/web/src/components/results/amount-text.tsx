// An amount from a use case view (Requirements 1.5, 4.9, 11.9): the exact
// decimal string computed by the Application_Layer, grouped for display. No
// arithmetic, no conversion to a JavaScript number.

import type { AmountView } from "@fiscalbridge/reconciliation-application";
import { formatAmountForDisplay } from "../../format/amount";

export interface AmountTextProps {
  readonly amount: AmountView;
  /** Appends the Currency_Code (default true). */
  readonly showCurrency?: boolean;
}

export function AmountText({ amount, showCurrency = true }: AmountTextProps) {
  return (
    <span className="font-mono whitespace-nowrap tabular-nums" data-amount={amount.decimal}>
      {formatAmountForDisplay(amount.decimal)}
      {showCurrency ? <span className="ml-1 text-xs text-fb-muted">{amount.money.currency}</span> : null}
    </span>
  );
}
