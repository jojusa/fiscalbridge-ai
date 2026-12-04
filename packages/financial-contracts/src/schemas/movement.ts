import { z } from "zod";
import { coded } from "./issue.js";
import { DirectionSchema, MovementReviewFlagSchema } from "./enums.js";
import {
  AccountScopeIdSchema,
  CalendarDateSchema,
  MoneyCodec,
  MovementIdSchema,
  NormalizedReferenceSchema,
  PositiveIntSchema,
} from "./primitives.js";

/**
 * Raw cell strings of a row keyed by header name, stored literally
 * (Requirement 5.9). `validate` rejects a `__proto__` key with
 * `RESERVED_KEY` instead of letting it disappear.
 */
export const OriginalValuesSchema = z.record(z.string(), z.string());

/**
 * Normalized bank or ledger movement (Glossary: Bank_Movement, Ledger_Movement).
 * Original_Amount_Text, Original_Reference and Original_Values are kept next to
 * the normalized values (Requirements 4.11, 5.18).
 *
 * Direction must agree with the sign of a non-zero Signed_Amount
 * (`DIRECTION_SIGN_MISMATCH`). A zero amount only exists under the
 * `accept-for-review` policy and then carries the `AMOUNT_ZERO` review flag.
 */
export const MovementSchema = z
  .strictObject({
    movementId: MovementIdSchema,
    externalId: z.string().min(1).optional(),
    accountScopeId: AccountScopeIdSchema,
    date: CalendarDateSchema,
    signedAmount: MoneyCodec,
    direction: DirectionSchema,
    originalAmountText: z.string(),
    originalReference: z.string(),
    normalizedReference: NormalizedReferenceSchema,
    description: z.string(),
    originalValues: OriginalValuesSchema,
    sourceRowNumber: PositiveIntSchema,
    reviewFlags: z.array(MovementReviewFlagSchema).optional(),
  })
  .superRefine((movement, ctx) => {
    const minor = movement.signedAmount.minorUnits;
    const expected = minor > 0n ? "Inflow" : minor < 0n ? "Outflow" : undefined;
    if (expected !== undefined && movement.direction !== expected) {
      ctx.addIssue({
        code: "custom",
        path: ["direction"],
        message: coded("DIRECTION_SIGN_MISMATCH", `Direction must be ${expected} for this Signed_Amount`),
      });
    }
    if (minor === 0n && !(movement.reviewFlags ?? []).includes("AMOUNT_ZERO")) {
      ctx.addIssue({
        code: "custom",
        path: ["reviewFlags"],
        message: coded("AMOUNT_ZERO", "A zero-amount movement must carry the AMOUNT_ZERO review flag"),
      });
    }
  });

export const BankMovementSchema = MovementSchema;
export const LedgerMovementSchema = MovementSchema;

export type Movement = z.infer<typeof MovementSchema>;
export type BankMovement = Movement;
export type LedgerMovement = Movement;
