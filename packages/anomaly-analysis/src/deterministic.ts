import {
  CONTRACT_VERSION,
  abs,
  formatMoney,
  type Anomaly,
  type AnomalyType,
  type Explanation,
  type Money,
  type MovementSource,
  type ReconciliationResult,
  type ReviewAction,
  type Uncertainty,
  type VerifiedFact,
} from "@fiscalbridge/financial-contracts";
import {
  FactCollector,
  booleanField,
  boundedText,
  countField,
  currencyField,
  minorUnitsField,
  moneyField,
  movementStatusOf,
  pairSides,
  sourceField,
  textField,
} from "./evidence-reader.js";

/*
 * Deterministic explanations (Requirement 10.1, design §3.5).
 *
 * `explainDeterministic` is a pure function of the Anomaly and the
 * Reconciliation_Result: no clock, no randomness, no I/O, so identical input
 * always yields an identical Explanation (Property 23). It is the default
 * explanation (AI_Mode `deterministic`) and the fallback for every rejected or
 * unavailable AI response; it explains and never decides (financial
 * invariant 10).
 *
 * Content rules, chosen so that the output passes the checks the Explanation
 * validator applies to AI responses (Requirements 10.6, 10.14, 10.15):
 *  - Verified facts are copied from the Evidence and the Movement_Status map
 *    (see the convention in evidence-reader.ts); at most 50, in a fixed order:
 *    Evidence facts first, then movement facts in Movement_ID order.
 *  - Cited Movement_IDs are the Evidence Movement_IDs, sorted and unique.
 *  - The summary states only amounts that are a Signed_Amount, an absolute
 *    Signed_Amount or the Amount_Difference of the Evidence, written as
 *    `<Currency_Code> <decimal>` from bigint Minor_Units. It never repeats
 *    imported free text (Original_Reference, description); it may name a
 *    Normalized_Reference (A–Z, 0–9 only, at most 200 characters) and a
 *    normalized Fee_Keyword.
 *  - No hypotheses: a deterministic explanation states only verified facts.
 *  - The echoed rule ID is the Evidence rule ID; no fallback reason is set.
 *
 * Review_Actions per Anomaly_Type (fixed list of Requirement 10.5):
 *
 *   | Anomaly_Type              | Review_Actions                                  |
 *   |---------------------------|-------------------------------------------------|
 *   | Amount_Difference         | verify_amounts, record_bank_fee_manually        |
 *   | Ambiguous_Match           | choose_correct_candidate                        |
 *   | Potential_Duplicate       | check_duplicate_posting (+ contact_bank, bank)  |
 *   | Reference_Collision       | choose_correct_candidate, verify_amounts        |
 *   | Currency_Mismatch         | confirm_currency                                |
 *   | Possible_Bank_Fee         | record_bank_fee_manually                        |
 *   | Unmatched_Bank_Movement   | check_missing_ledger_entry                      |
 *   | Unmatched_Ledger_Movement | check_missing_bank_movement                     |
 *
 * Uncertainty is fixed per Anomaly_Type and describes how open the cause is,
 * not the rule's Confidence_Level: Medium when the Evidence narrows the cause
 * to a known check (amount difference, duplicate signature, shared reference,
 * currency, fee keyword); High when the Evidence cannot point to a cause
 * (several equally valid candidates, or no counterpart at all).
 */

/** Uncertainty of the deterministic Explanation per Anomaly_Type. */
export const DETERMINISTIC_UNCERTAINTY: Readonly<Record<AnomalyType, Uncertainty>> = Object.freeze({
  Amount_Difference: "Medium",
  Ambiguous_Match: "High",
  Potential_Duplicate: "Medium",
  Reference_Collision: "Medium",
  Currency_Mismatch: "Medium",
  Possible_Bank_Fee: "Medium",
  Unmatched_Bank_Movement: "High",
  Unmatched_Ledger_Movement: "High",
});

/** Maximum verified facts and cited Movement_IDs (bounds of the Explanation schema). */
const MAX_VERIFIED_FACTS = 50;
const MAX_CITED_MOVEMENT_IDS = 200;

interface TemplateOutput {
  readonly summary: string;
  readonly recommendations: readonly ReviewAction[];
}

type Template = (anomaly: Anomaly, run: ReconciliationResult, facts: FactCollector) => TemplateOutput;

// ---------------------------------------------------------------- text helpers

function amountText(amount: Money): string {
  return `${amount.currency} ${formatMoney(amount)}`;
}

function absoluteAmountText(amount: Money): string {
  return amountText(abs(amount));
}

function plural(count: string, singular: string, pluralForm: string): string {
  return `${count} ${count === "1" ? singular : pluralForm}`;
}

function dayDistance(days: number): string {
  const magnitude = days < 0 ? -days : days;
  return magnitude === 1 ? "1 day" : `${String(magnitude)} days`;
}

function opposite(source: MovementSource): MovementSource {
  return source === "bank" ? "ledger" : "bank";
}

function groupMovements(groupSize: string, source: MovementSource | undefined): string {
  return source === undefined ? `${groupSize} movements` : `${groupSize} ${source} movements`;
}

function chunkSentence(index: string | undefined, count: string | undefined): string {
  return index !== undefined && count !== undefined && count !== "1"
    ? ` This anomaly lists part ${index} of ${count} of the group.`
    : "";
}

function sortedUnique(ids: readonly string[]): string[] {
  return [...new Set(ids)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/** Movement status facts for every Evidence movement, in Movement_ID order. */
function statusFacts(anomaly: Anomaly, run: ReconciliationResult, facts: FactCollector): void {
  for (const id of sortedUnique(anomaly.evidence.movementIds)) {
    facts.movement(id, "movementStatus", movementStatusOf(run, id));
  }
}

/** Facts of a single movement recorded with unprefixed keys (classification Evidence). */
function singleMovementFacts(anomaly: Anomaly, run: ReconciliationResult, facts: FactCollector): void {
  const fields = anomaly.evidence.comparedFields;
  for (const id of anomaly.evidence.movementIds) {
    facts.movement(id, "source", sourceField(fields, "source"));
    facts.movement(id, "date", textField(fields, "date"));
    facts.movementAmount(id, moneyField(fields, "signedAmount"));
    facts.movement(id, "direction", textField(fields, "direction"));
    facts.movement(id, "accountScopeId", textField(fields, "accountScopeId"));
    const reference = textField(fields, "normalizedReference");
    if (reference !== "") facts.movement(id, "normalizedReference", reference);
    facts.movement(id, "movementStatus", movementStatusOf(run, id));
  }
}

/** Facts of one side of pair Evidence (`bank.*` or `ledger.*`). */
function pairSideFacts(id: string, prefix: MovementSource, anomaly: Anomaly, run: ReconciliationResult, facts: FactCollector): void {
  const fields = anomaly.evidence.comparedFields;
  facts.movement(id, "source", prefix);
  facts.movement(id, "date", textField(fields, `${prefix}.date`));
  facts.movementAmount(id, moneyField(fields, `${prefix}.signedAmount`));
  facts.movement(id, "direction", textField(fields, `${prefix}.direction`));
  facts.movement(id, "accountScopeId", textField(fields, `${prefix}.accountScopeId`));
  const reference = textField(fields, `${prefix}.normalizedReference`);
  if (reference !== "") facts.movement(id, "normalizedReference", reference);
  facts.movement(id, "movementStatus", movementStatusOf(run, id));
}

// ---------------------------------------------------------------- templates

const amountDifference: Template = (anomaly, run, facts) => {
  const { evidence } = anomaly;
  const fields = evidence.comparedFields;
  const bank = moneyField(fields, "bank.signedAmount");
  const ledger = moneyField(fields, "ledger.signedAmount");
  const reference = boundedText(textField(fields, "bank.normalizedReference"));
  const kind = textField(fields, "referenceMatchKind");

  facts.evidenceAmount("amountDifference", evidence.amountDifference);
  if (evidence.dateDifferenceDays !== undefined) facts.evidence("dateDifferenceDays", String(evidence.dateDifferenceDays));
  facts.evidence("referenceMatchKind", kind);
  // Pair Evidence names sides (`bank.*`, `ledger.*`) but not their Movement_IDs; the Match supplies them.
  const sides = pairSides(anomaly, run);
  if (sides === undefined) {
    statusFacts(anomaly, run, facts);
  } else {
    for (const id of sortedUnique([sides.bankId, sides.ledgerId])) {
      pairSideFacts(id, id === sides.bankId ? "bank" : "ledger", anomaly, run, facts);
    }
  }

  const sharing = reference !== undefined && reference !== "" ? ` that share the reference ${reference}` : "";
  const parts: string[] = [
    bank !== undefined && ledger !== undefined
      ? `Rule ${evidence.ruleId} proposes pairing a bank movement of ${amountText(bank)} with a ledger movement of ${amountText(ledger)}${sharing}.`
      : `Rule ${evidence.ruleId} proposes pairing a bank movement with a ledger movement whose amounts differ${sharing}.`,
  ];
  if (evidence.amountDifference !== undefined) {
    parts.push(`The bank amount minus the ledger amount is ${amountText(evidence.amountDifference)}.`);
  }
  if (evidence.dateDifferenceDays !== undefined) {
    const days = evidence.dateDifferenceDays;
    parts.push(
      days === 0
        ? "Both movements have the same date."
        : `The bank date is ${dayDistance(days)} ${days > 0 ? "after" : "before"} the ledger date.`,
    );
  }
  parts.push("The match is never reconciled automatically; approving it changes no amount and creates no adjusting entry.");
  return { summary: parts.join(" "), recommendations: ["verify_amounts", "record_bank_fee_manually"] };
};

const ambiguousMatch: Template = (anomaly, run, facts) => {
  const { evidence } = anomaly;
  const fields = evidence.comparedFields;
  const probeId = textField(fields, "probe.movementId");
  const probeSource = sourceField(fields, "probe.source");
  const probeAmount = moneyField(fields, "probe.signedAmount");
  const candidates = evidence.candidateMovementIds ?? [];
  const total = String(evidence.candidateTotal ?? candidates.length);
  const recorded = String(candidates.length);
  const saturated = booleanField(fields, "saturated");

  facts.evidence("candidateTotal", total);
  facts.evidence("recordedCandidates", recorded);
  if (saturated !== undefined) facts.evidence("saturated", String(saturated));
  if (probeId !== undefined && probeSource !== undefined) {
    facts.movement(probeId, "source", probeSource);
    facts.movement(probeId, "date", textField(fields, "probe.date"));
    facts.movementAmount(probeId, probeAmount);
    facts.movement(probeId, "direction", textField(fields, "probe.direction"));
    facts.movement(probeId, "accountScopeId", textField(fields, "probe.accountScopeId"));
    const reference = textField(fields, "probe.normalizedReference");
    if (reference !== "") facts.movement(probeId, "normalizedReference", reference);
    facts.movement(probeId, "movementStatus", movementStatusOf(run, probeId));
    for (const id of candidates) facts.movement(id, "source", opposite(probeSource));
  }
  statusFacts(anomaly, run, facts);

  const subject =
    probeId !== undefined && probeSource !== undefined
      ? `the ${probeSource} movement ${probeId}${probeAmount === undefined ? "" : ` of ${amountText(probeAmount)}`}`
      : "one movement";
  const candidateKind = probeSource === undefined ? "candidate movements" : `candidate ${opposite(probeSource)} movements`;
  const parts = [
    `Under rule ${evidence.ruleId}, ${subject} has ${total} ${candidateKind}, so no candidate was selected automatically.`,
    saturated === true
      ? `Only the first ${recorded} candidates by Movement_ID are recorded; no candidate, recorded or not, can be reconciled automatically.`
      : "Each recorded candidate has its own match proposal waiting for review.",
    "Choose the correct candidate and reject the others.",
  ];
  return { summary: parts.join(" "), recommendations: ["choose_correct_candidate"] };
};

const potentialDuplicate: Template = (anomaly, run, facts) => {
  const fields = anomaly.evidence.comparedFields;
  const source = sourceField(fields, "source");
  const date = textField(fields, "date");
  const amount = moneyField(fields, "signedAmount");
  const basis = textField(fields, "signatureBasis");
  const reference = boundedText(textField(fields, "normalizedReference"));
  const groupSize = countField(fields, "groupSize") ?? String(anomaly.evidence.movementIds.length);
  const chunkIndex = countField(fields, "chunkIndex");
  const chunkCount = countField(fields, "chunkCount");

  facts.evidence("groupSize", groupSize);
  facts.evidence("chunkIndex", chunkIndex);
  facts.evidence("chunkCount", chunkCount);
  facts.evidence("signatureBasis", basis);
  if (basis === "reference") facts.evidence("normalizedReference", reference);
  facts.evidence("referenceMatchKind", textField(fields, "referenceMatchKind"));
  for (const id of sortedUnique(anomaly.evidence.movementIds)) {
    facts.movement(id, "source", source);
    facts.movement(id, "date", date);
    facts.movementAmount(id, amount);
    if (basis === "reference") facts.movement(id, "normalizedReference", reference);
    facts.movement(id, "movementStatus", movementStatusOf(run, id));
  }

  const who = groupMovements(groupSize, source);
  const shared: string[] = [];
  if (date !== undefined) shared.push(`the date ${date}`);
  if (amount !== undefined) shared.push(`the amount ${amountText(amount)}`);
  shared.push(basis === "reference" && reference !== undefined ? `the reference ${reference}` : "the same description");
  const parts = [
    `${who} share ${shared.join(", ")}.`,
    "They may be one transaction recorded twice or separate transactions that look identical; every movement is kept with its own Movement_ID and none is reconciled automatically.",
  ];
  const recommendations: ReviewAction[] = source === "bank" ? ["check_duplicate_posting", "contact_bank"] : ["check_duplicate_posting"];
  return { summary: parts.join(" ") + chunkSentence(chunkIndex, chunkCount), recommendations };
};

const referenceCollision: Template = (anomaly, run, facts) => {
  const fields = anomaly.evidence.comparedFields;
  const source = sourceField(fields, "source");
  const reference = boundedText(textField(fields, "normalizedReference"));
  const groupSize = countField(fields, "groupSize") ?? String(anomaly.evidence.movementIds.length);
  const chunkIndex = countField(fields, "chunkIndex");
  const chunkCount = countField(fields, "chunkCount");

  facts.evidence("normalizedReference", reference);
  facts.evidence("referenceMatchKind", textField(fields, "referenceMatchKind"));
  facts.evidence("groupSize", groupSize);
  facts.evidence("chunkIndex", chunkIndex);
  facts.evidence("chunkCount", chunkCount);
  // `members.<i>.*` lists the members in Movement_ID order, the order of the Evidence Movement_IDs.
  sortedUnique(anomaly.evidence.movementIds).forEach((id, i) => {
    facts.movement(id, "source", source);
    facts.movement(id, "normalizedReference", reference);
    facts.movement(id, "currency", currencyField(fields, `members.${String(i)}.currency`));
    facts.movement(id, "movementStatus", movementStatusOf(run, id));
  });

  const who = groupMovements(groupSize, source);
  const what = reference === undefined ? "the same normalized reference" : `the normalized reference ${reference}`;
  const parts = [
    `${who} share ${what} but are not one duplicate group, so their date, amount or description differ.`,
    "A shared reference never reconciles a movement automatically; every match involving these movements needs review.",
  ];
  return { summary: parts.join(" ") + chunkSentence(chunkIndex, chunkCount), recommendations: ["choose_correct_candidate", "verify_amounts"] };
};

const currencyMismatch: Template = (anomaly, run, facts) => {
  const { evidence } = anomaly;
  const fields = evidence.comparedFields;
  const reference = boundedText(textField(fields, "normalizedReference"));
  const bankCurrency = currencyField(fields, "bank.currency");
  const ledgerCurrency = currencyField(fields, "ledger.currency");
  const bankGroupSize = countField(fields, "bankGroupSize");
  const ledgerGroupSize = countField(fields, "ledgerGroupSize");
  const chunkIndex = countField(fields, "chunkIndex");
  const chunkCount = countField(fields, "chunkCount");

  facts.evidence("normalizedReference", reference);
  facts.evidence("referenceMatchKind", textField(fields, "referenceMatchKind"));
  facts.evidence("bankCurrency", bankCurrency);
  facts.evidence("ledgerCurrency", ledgerCurrency);
  facts.evidence("bankGroupSize", bankGroupSize);
  facts.evidence("ledgerGroupSize", ledgerGroupSize);
  facts.evidence("chunkIndex", chunkIndex);
  facts.evidence("chunkCount", chunkCount);
  if (evidence.dateDifferenceDays !== undefined) facts.evidence("dateDifferenceDays", String(evidence.dateDifferenceDays));
  for (const id of sortedUnique(evidence.movementIds)) {
    facts.movement(id, "normalizedReference", reference);
    facts.movement(id, "movementStatus", movementStatusOf(run, id));
  }

  const bankPart = bankGroupSize === undefined ? "Bank movements" : plural(bankGroupSize, "bank movement", "bank movements");
  const ledgerPart = ledgerGroupSize === undefined ? "ledger movements" : plural(ledgerGroupSize, "ledger movement", "ledger movements");
  const what = reference === undefined ? "the same reference" : `the reference ${reference}`;
  const currencies =
    bankCurrency !== undefined && ledgerCurrency !== undefined
      ? `, but the bank side is in ${bankCurrency} and the ledger side is in ${ledgerCurrency}`
      : " in different currencies";
  const parts = [
    `${bankPart} and ${ledgerPart} share ${what}${currencies}.`,
    "Amounts in different currencies are never compared or converted, so no match was created.",
  ];
  return { summary: parts.join(" ") + chunkSentence(chunkIndex, chunkCount), recommendations: ["confirm_currency"] };
};

const possibleBankFee: Template = (anomaly, run, facts) => {
  const fields = anomaly.evidence.comparedFields;
  const amount = moneyField(fields, "signedAmount");
  const date = textField(fields, "date");
  const keyword = boundedText(textField(fields, "feeKeyword"));
  // Fee_Max_Amount is recorded as Minor_Units in the currency and Scale of the movement.
  const feeMax = amount === undefined ? undefined : minorUnitsField(fields, "feeMaxAmount.minorUnits", amount);

  facts.evidence("feeKeyword", keyword);
  facts.evidenceAmount("feeMaxAmount", feeMax);
  singleMovementFacts(anomaly, run, facts);

  const id = anomaly.evidence.movementIds[0] ?? "";
  const outflow = amount === undefined ? "an outflow" : `an outflow of ${absoluteAmountText(amount)}`;
  const parts = [
    `The bank movement ${id} is ${outflow}${date === undefined ? "" : ` dated ${date}`} that matched no ledger movement.`,
    `Its description contains the fee keyword ${keyword ?? "configured for bank fees"} and the amount is within the configured fee limit, so it may be a bank fee not yet recorded in the ledger.`,
  ];
  return { summary: parts.join(" "), recommendations: ["record_bank_fee_manually"] };
};

function unmatched(source: MovementSource): Template {
  return (anomaly, run, facts) => {
    const fields = anomaly.evidence.comparedFields;
    const amount = moneyField(fields, "signedAmount");
    const date = textField(fields, "date");
    const direction = textField(fields, "direction");
    singleMovementFacts(anomaly, run, facts);

    const id = anomaly.evidence.movementIds[0] ?? "";
    const flow = direction === "Inflow" ? "an inflow" : direction === "Outflow" ? "an outflow" : "a movement";
    const detail = `${flow}${amount === undefined ? "" : ` of ${absoluteAmountText(amount)}`}${date === undefined ? "" : ` dated ${date}`}`;
    const other = opposite(source);
    const parts = [
      `The ${source} movement ${id} is ${detail} and matched no ${other} movement under the enabled rules.`,
      source === "bank"
        ? "The ledger entry may be missing or recorded with a different amount, date or reference."
        : "The bank movement may be missing from the statement or recorded with a different amount, date or reference.",
    ];
    return {
      summary: parts.join(" "),
      recommendations: [source === "bank" ? "check_missing_ledger_entry" : "check_missing_bank_movement"],
    };
  };
}

const TEMPLATES: Readonly<Record<AnomalyType, Template>> = Object.freeze({
  Amount_Difference: amountDifference,
  Ambiguous_Match: ambiguousMatch,
  Potential_Duplicate: potentialDuplicate,
  Reference_Collision: referenceCollision,
  Currency_Mismatch: currencyMismatch,
  Possible_Bank_Fee: possibleBankFee,
  Unmatched_Bank_Movement: unmatched("bank"),
  Unmatched_Ledger_Movement: unmatched("ledger"),
});

function runTemplate(anomaly: Anomaly, run: ReconciliationResult): { output: TemplateOutput; facts: VerifiedFact[] } {
  const facts = new FactCollector(anomaly);
  const output = TEMPLATES[anomaly.type](anomaly, run, facts);
  return { output, facts: facts.facts() };
}

/**
 * Every verified fact the deterministic template of the Anomaly_Type derives
 * from the Evidence and the Reconciliation_Result, without the 50-fact cap of
 * the Explanation. The Explanation validator uses it as the reference for the
 * facts of a generative response (Requirement 10.14). Pure.
 */
export function collectVerifiableFacts(anomaly: Anomaly, run: ReconciliationResult): VerifiedFact[] {
  return runTemplate(anomaly, run).facts;
}

/**
 * Deterministic Explanation of one Anomaly from its Evidence and the
 * Reconciliation_Result (Requirement 10.1). Pure; never throws for a
 * contract-valid Anomaly; reads no Match_Status-changing input and changes
 * nothing.
 */
export function explainDeterministic(anomaly: Anomaly, run: ReconciliationResult): Explanation {
  const { output, facts } = runTemplate(anomaly, run);
  return {
    contractVersion: CONTRACT_VERSION,
    anomalyType: anomaly.type,
    ruleId: anomaly.evidence.ruleId,
    source: "Deterministic",
    summary: output.summary,
    verifiedFacts: facts.slice(0, MAX_VERIFIED_FACTS),
    hypotheses: [],
    recommendations: [...output.recommendations],
    uncertainty: DETERMINISTIC_UNCERTAINTY[anomaly.type],
    citedMovementIds: sortedUnique(anomaly.evidence.movementIds).slice(0, MAX_CITED_MOVEMENT_IDS),
  };
}
