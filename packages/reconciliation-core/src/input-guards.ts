import { err, ok, type Movement, type Result } from "@fiscalbridge/financial-contracts";

/** Error code for a Movement_ID that appears more than once in the engine input (Requirement 6.14). */
export type DuplicateMovementIdErrorCode = "DUPLICATE_MOVEMENT_ID";

/**
 * Engine guard (Requirement 6.14): `DUPLICATE_MOVEMENT_ID` when any Movement_ID
 * appears more than once across the bank and ledger inputs together (within one
 * side or across sides). Linear in the input size; order-independent.
 */
export function checkUniqueMovementIds(
  bank: readonly Pick<Movement, "movementId">[],
  ledger: readonly Pick<Movement, "movementId">[],
): Result<undefined, DuplicateMovementIdErrorCode> {
  const seen = new Set<string>();
  for (const side of [bank, ledger]) {
    for (const movement of side) {
      if (seen.has(movement.movementId)) return err("DUPLICATE_MOVEMENT_ID");
      seen.add(movement.movementId);
    }
  }
  return ok(undefined);
}
