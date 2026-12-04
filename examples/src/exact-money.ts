// Exact money with bigint minor units. Parsing, arithmetic and formatting never use a JavaScript
// number for an amount, so amounts above 2^53 minor units keep their exact value.
import {
  DEFAULT_CURRENCY_TABLE,
  add,
  cmp,
  formatMinorUnits,
  formatMoney,
  moneyOf,
  parseDecimalString,
  sameCurrency,
  type Result,
} from "@fiscalbridge/financial-contracts";

function expectOk<T, E extends string>(result: Result<T, E>, label: string): T {
  if (!result.ok) {
    throw new Error(`${label} failed: ${result.error}`);
  }
  return result.value;
}

// 90071992547409.93 COP is 9007199254740993 minor units, one more than 2^53: a JavaScript
// number cannot hold it exactly.
const AMOUNT_TEXT = "90071992547409.93";
const EXPECTED_MINOR_UNITS = 9007199254740993n;

const table = DEFAULT_CURRENCY_TABLE;
const scale = expectOk(table.scaleOf("COP"), "scale of COP");
const minorUnits = expectOk(parseDecimalString(AMOUNT_TEXT, scale), "parse amount");
if (minorUnits !== EXPECTED_MINOR_UNITS) {
  throw new Error(`unexpected minor units: ${minorUnits.toString()}`);
}

const amount = expectOk(moneyOf(table, minorUnits, "COP"), "COP money");
const oneMinorUnit = expectOk(moneyOf(table, 1n, "COP"), "one minor unit");
const total = expectOk(add(amount, oneMinorUnit), "add one minor unit");
const order = expectOk(cmp(total, amount), "compare");

console.log(`parsed minor units: ${minorUnits.toString()} at scale ${String(scale)}`);
console.log(`formatted amount: ${formatMoney(amount)}`);
console.log(`plus one minor unit: ${formatMoney(total)} (compare result ${String(order)})`);
console.log(`formatted from minor units: ${formatMinorUnits(total.minorUnits, scale)}`);

const usd = expectOk(moneyOf(table, 1n, "USD"), "USD money");
console.log(`COP and USD share a currency: ${String(sameCurrency(amount, usd))}`);
const mismatch = add(amount, usd);
if (mismatch.ok) {
  throw new Error("adding COP and USD must fail");
}
console.log(`adding COP and USD is rejected with ${mismatch.error}`);
