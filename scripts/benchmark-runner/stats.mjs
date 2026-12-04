// Integer statistics and formatting for the Benchmark_Runner. Wall times stay
// bigint nanoseconds and heap sizes integer bytes; text is built with integer
// division, so no floating-point rounding is involved.

const NS_PER_MS = 1_000_000n;
const BYTES_PER_MIB = 1_048_576n;

function sortedCopy(values) {
  return [...values].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/** Median of bigint values: middle value, or the mean of the two middle values (truncated to 1 ns). */
export function median(values) {
  if (values.length === 0) throw new Error("median of an empty list");
  const s = sortedCopy(values);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[mid] : (s[mid - 1] + s[mid]) / 2n;
}

/** Nearest-rank percentile (`p` integer 1..100): the value at rank ceil(p/100 × n). For n = 10 and p = 95 that is the maximum. */
export function percentile(values, p) {
  if (values.length === 0) throw new Error("percentile of an empty list");
  const s = sortedCopy(values);
  const rank = Math.ceil((p * s.length) / 100);
  return s[Math.min(Math.max(rank, 1), s.length) - 1];
}

export function minimum(values) {
  return sortedCopy(values)[0];
}

export function maximum(values) {
  const s = sortedCopy(values);
  return s[s.length - 1];
}

/** Nanoseconds as milliseconds with three decimals, for example 1234567890n → "1234.567". */
export function nsToMsText(ns) {
  const negative = ns < 0n;
  const a = negative ? -ns : ns;
  const whole = a / NS_PER_MS;
  const micros = (a % NS_PER_MS) / 1_000n;
  return `${negative ? "-" : ""}${whole.toString()}.${micros.toString().padStart(3, "0")}`;
}

/** Bytes as MiB with one decimal, rounded half-up, for example 1572864 → "1.5". */
export function bytesToMibText(bytes) {
  const b = BigInt(bytes);
  const negative = b < 0n;
  const a = negative ? -b : b;
  const tenths = (a * 10n + BYTES_PER_MIB / 2n) / BYTES_PER_MIB;
  return `${negative ? "-" : ""}${(tenths / 10n).toString()}.${(tenths % 10n).toString()}`;
}
