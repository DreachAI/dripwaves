import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { defineConfig } from "vitest/config";

const root = resolve(import.meta.dirname, "../../..");
const plant = process.env.SIM_PLANT ?? "-";

const plants: Record<string, readonly [file: string, from: string, to: string]> = {
  ot_seventh_day: ["wages/contract/overtime.ts", "const seventhDay = seventh && day === 6;", "const seventhDay = false;"],
  gl_cash_leg: [
    "backoffice/accounting.ts",
    'postings: [posting(account, "debit", paid), posting("receivable", "credit", paid)],',
    'postings: [...(account === "cash" ? [] : [posting(account, "debit", paid)]), posting("receivable", "credit", paid)],',
  ],
  gl_noncash_settlement: [
    "backoffice/accounting.ts",
    'CLIENT_APPLIED[entryKind === "write_off" || entryKind === "msp_fee" ? entryKind : "payment"];',
    'CLIENT_APPLIED.payment;',
  ],
  gl_reversal_side: [
    "backoffice/accounting.ts",
    'posting("receivable", earlier ? "credit" : "debit", money.gross)',
    'posting("receivable", "debit", money.gross)',
  ],
  ach_banking_day: [
    "backoffice/contract/ach.ts",
    "const scheduled = bankingDayBy(payDay);",
    "const scheduled = payDay;",
  ],
  vendor_due_date: [
    "backoffice/store/vendorBill.ts",
    "coalesce(o.due_on, o.days_after_client_paid +",
    "coalesce(o.due_on, (1 + o.days_after_client_paid) +",
  ],
  payment_reversal_sign: [
    "backoffice/store/payment.ts",
    "${undo.paidOn}::date, u.currency, -u.amount,",
    "${undo.paidOn}::date, u.currency, u.amount,",
  ],
  deduction_cap: [
    "backoffice/payDeductions.ts",
    "const lifetime = capRoom(deduction.cap_usd, priorTaken?.lifetimeUsd, installment);",
    "const lifetime = installment;",
  ],
  contractor_multiple: [
    "backoffice/payLines.ts",
    "? straightLines(card.lines)",
    "? card.lines",
  ],
  // Leave the unique pay anchor alone; an adjustment can commit the same work again.
  double_pay: [
    "backoffice/ops/issuePaychecks.ts",
    "await insertPaycheckLines(db, batch.weekEnding, lineRecords);",
    `await insertPaycheckLines(db, batch.weekEnding, lineRecords.flatMap((line) =>
      WORKED_PAY_KINDS.has(line.code) ? [line, { ...line, kind: "adjustment" }] : [line]));`,
  ],
  settlement_underpayment: [
    "backoffice/store/paycheck.ts",
    "set net = u.net,\n      gross = a.gross + u.gross_delta,",
    "set net = u.net - 10,\n      gross = a.gross + u.gross_delta - 10,",
  ],
  lost_replay_guard: [
    "backoffice/ops/issuePaychecks.ts",
    "  if (record !== undefined) {",
    "  if (record !== undefined && false) {",
  ],
  sales_tax_or_credit: [
    "backoffice/invoicePart.ts",
    "amount: share(tax.amount, credited?.tax),",
    'amount: "0.00",',
  ],
  sick_leave_accrual_drop: ["backoffice/paySick.ts", "balance += entry?.worked ?? 0n;", "balance += 0n;"],
  meal_penalty_skip: [
    "backoffice/payMeals.ts",
    "for (const { companyId, workday, kind, amount, applicationId } of meals) {",
    "for (const { companyId, workday, kind, amount, applicationId } of []) {",
  ],
  placement_fee_drop: [
    "backoffice/accounting.ts",
    'if (line.kind === "placement_fee") account = "placement_fees";',
    'if (line.kind === "placement_fee") continue;',
  ],
  opening_ytd_drop: [
    "backoffice/payStub.ts",
    "    if (recorded === null) return [];\n    const netUsd",
    "    if (recorded === null || prior.week_ending === null) return [];\n    const netUsd",
  ],
  give_back_drop: ["backoffice/payDeductions.ts", "entry.gives_back ? -limit :", "entry.gives_back ? 0n :"],
  overpayment_resolve_drop: [
    "backoffice/payQuote.ts",
    'remainingUsd: closed ? "0.00" : signedAmount(remaining),',
    "remainingUsd: signedAmount(remaining),",
  ],
  prenote_wait_skip: ["backoffice/contract/ach.ts", "if (!prenoteDays || (qualifyingDate !== null", "if (reserved.has(key) || (qualifyingDate !== null"],
  role_guard_drop: ["base/caller.ts", "if (adminInPerson(caller)) return null;", "if (inPerson(caller)) return null;"],
  nacha_entry_hash: ["backoffice/reportingAch.ts", "achNum(hash % 10_000_000_000, 10)", "achNum((hash + 1) % 10_000_000_000, 10)"],
  credit_preview_drift: [
    "backoffice/ops/invoices.ts",
    "amountUsd: signedAmount(source.principal),",
    "amountUsd: signedAmount(source.principal + 1_000_000n),",
  ],
  credit_cap_bypass: ["backoffice/invoicePart.ts", "if (asked > most)", "if (asked > most && asked > 1_000_000_000_000n)"],
  writeoff_aging_leak: [
    "backoffice/store/openInvoice.ts",
    "where p.workspace_id = ${db.workspaceId}::uuid and p.invoice_id = a.id\n",
    "where p.workspace_id = ${db.workspaceId}::uuid and p.invoice_id = a.id and p.kind <> 'credit_memo'\n",
  ],
  gl_employer_bleed: [
    "backoffice/store/payrollAccounting.ts",
    "select run_id, employer_id, max(employer_name) as employer_name, week_ending, recorded_at,",
    "select run_id, employer_id, max(max(employer_name)) over () as employer_name, week_ending, recorded_at,",
  ],
  repaid_hours_baseline: ["backoffice/payQuote.ts", "const net = difference - balance.outside;", "const net = difference;"],
  year_rollover: [
    "backoffice/store/paycheckHistory.ts",
    "and k.pay_date between ${window.fromDay}::date and ${window.throughDay}::date",
    "and k.pay_date <= ${window.throughDay}::date",
  ],
};

function replaceOnce(code: string, from: string, to: string, label: string): string {
  const at = code.indexOf(from);
  if (at < 0 || code.indexOf(from, at + from.length) !== -1) {
    throw new Error(`${label}: expected exactly one production match`);
  }
  return code.slice(0, at) + to + code.slice(at + from.length);
}

const timeout = [
  "export const SESSION = {\n  jit: \"off\",\n  statement_timeout: 15_000,\n  lock_timeout: 3_000,\n  idle_in_transaction_session_timeout: 15_000,\n} as const;",
  "export const SESSION = { jit: \"off\", statement_timeout: 0, lock_timeout: 0, idle_in_transaction_session_timeout: 0 } as const;",
] as const;
const shifted = process.env.SIM_SHIFTED_CLOCK === "1";
if (plant !== "-" && !Object.hasOwn(plants, plant)) throw new Error(`Unknown SIM_PLANT ${plant}`);
const mutation = plants[plant];
const changes = shifted ? [["base/pool.ts", ...timeout] as const] : [];
const transforms: readonly (readonly [string, string, string])[] = mutation ? [...changes, mutation] : changes;
for (const [file, from, to] of transforms) replaceOnce(readFileSync(resolve(root, file), "utf8"), from, to, file);

export default defineConfig({
  root,
  plugins: [
    {
      name: "backoffice-sandbox-memory-only",
      enforce: "pre",
      transform(code, id) {
        const path = id.split("?")[0];
        const found = transforms.find(([file]) => path === resolve(root, file));
        if (!found) return;
        const changed = replaceOnce(code, found[1], found[2], found[0]);
        if (found === mutation && process.env.SIM_MUTATION_LOG) writeFileSync(process.env.SIM_MUTATION_LOG, plant);
        return { code: changed, map: null };
      },
    },
  ],
  test: {
    include: ["wiring/test/sim/sim.test.ts"],
    // Vitest 5's source-keyed on-disk transform cache otherwise crosses plant and clock modes.
    fsModuleCache: false,
    pool: "forks",
    maxWorkers: 1,
    testTimeout: 2_700_000,
    hookTimeout: 30_000,
  },
});
