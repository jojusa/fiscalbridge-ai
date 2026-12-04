// Short display form of an identifier (Movement_ID, Match ID, Anomaly ID, Run
// ID). The IDs are content hashes of up to 128 characters; tables show a short
// form and keep the full value reachable through the `title` attribute, a
// visually hidden copy for assistive technology and the copy button.
//
// This is display only: the full value is always what links, API calls and
// exports use.

/** Identifiers up to this length are shown whole. */
export const SHORT_ID_MAX_LENGTH = 14;
const HEAD_LENGTH = 6;
const TAIL_LENGTH = 4;
const ELLIPSIS = "…";
/** A readable type prefix such as `BANK-`, `LEDGER-`, `MCH-` or `ANM-` in front of the hash. */
const TYPE_PREFIX = /^[A-Za-z]{2,8}[-_:]/;

/**
 * `BANK-3fa9…b2e4` for a prefixed hash and `3fa91c…b2e4` for a bare hash; the
 * identifier itself when it is short. The readable prefix is kept and the hash
 * contributes its first and last characters, so two IDs of the same kind stay
 * distinguishable.
 */
export function abbreviateId(id: string): string {
  if (id.length <= SHORT_ID_MAX_LENGTH) return id;
  const prefix = TYPE_PREFIX.exec(id)?.[0] ?? "";
  const hash = id.slice(prefix.length);
  if (prefix !== "" && hash.length > HEAD_LENGTH + TAIL_LENGTH) return `${prefix}${hash.slice(0, TAIL_LENGTH)}${ELLIPSIS}${hash.slice(-TAIL_LENGTH)}`;
  return `${id.slice(0, HEAD_LENGTH)}${ELLIPSIS}${id.slice(-TAIL_LENGTH)}`;
}

/** What a movement row shows as its identifier: the External_ID when the file has one, else the short Movement_ID. */
export function movementLabel(movement: { readonly movementId: string; readonly externalId?: string | undefined }): string {
  const external = movement.externalId?.trim();
  return external === undefined || external === "" ? abbreviateId(movement.movementId) : external;
}
