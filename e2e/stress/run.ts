import { e1 } from "./e1-data-reads.js";
import { e2 } from "./e2-token-issuance.js";
import { e3 } from "./e3-consent-concurrency.js";
import { e4 } from "./e4-chain-under-load.js";
import { e5 } from "./e5-rate-limits.js";
import { e6 } from "./e6-failures.js";
import { e7 } from "./e7-revocation-under-load.js";
import { context, failureCount, heading, machine, out } from "./lib.js";
import { logs } from "./logs-scan.js";
import { setup } from "./setup.js";

const SCENARIOS: Record<string, (ctx: Awaited<ReturnType<typeof context>>) => Promise<void>> = {
  setup,
  e1,
  e2,
  e3,
  e4,
  e5,
  e6,
  e7,
  logs,
};

const names = process.argv.slice(2);
if (names.length === 0 || names.some((name) => !(name in SCENARIOS))) {
  process.stderr.write(`usage: npm run -s stress -- <${Object.keys(SCENARIOS).join("|")}> [...]\n`);
  process.exit(2);
}

heading(`Stress run ${new Date().toISOString()}: ${names.join(", ")}`);
for (const line of machine()) out(`  ${line}`);
out("  Local run against the Docker stack on the same machine: not a production capacity measurement.");
const ctx = await context();
for (const name of names) await SCENARIOS[name]!(ctx);
heading(`Result: ${failureCount() === 0 ? "all checks passed" : `${failureCount()} checks failed`}`);
process.exitCode = failureCount() === 0 ? 0 : 1;
