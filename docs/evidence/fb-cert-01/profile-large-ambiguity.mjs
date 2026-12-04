import { DEFAULT_RULE_CONFIG, reconcile } from "@fiscalbridge/reconciliation-core";
import { buildScenario, scenarioSeed } from "../../scripts/benchmark-runner/scenarios.mjs";
const { bank, ledger } = buildScenario("Large_Ambiguity", scenarioSeed("Large_Ambiguity", 20261201));
reconcile(bank, ledger, DEFAULT_RULE_CONFIG);
const t0 = process.hrtime.bigint();
const r = reconcile(bank, ledger, DEFAULT_RULE_CONFIG);
const t1 = process.hrtime.bigint();
console.log(`ms=${(t1 - t0) / 1000000n} ok=${r.ok} matches=${r.ok ? r.value.matches.length : 0} anomalies=${r.ok ? r.value.anomalies.length : 0}`);
