/**
 * Errors are values: domain functions return `Result<T, Code>` with a stable
 * string error code instead of throwing for expected conditions.
 */

/** Successful outcome carrying a value. */
export interface Ok<T> {
  readonly ok: true;
  readonly value: T;
}

/** Failed outcome carrying a stable string error code and no value. */
export interface Err<E extends string> {
  readonly ok: false;
  readonly error: E;
}

export type Result<T, E extends string> = Ok<T> | Err<E>;

export function ok<T>(value: T): Ok<T> {
  return { ok: true, value };
}

export function err<E extends string>(error: E): Err<E> {
  return { ok: false, error };
}
