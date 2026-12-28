/** Runs without a database: node --test oracle.test.ts. Every rule must fire on its own corruption and stay quiet on a good file. */
import assert from "node:assert/strict";
import { test } from "node:test";
import * as O from "./oracle.ts";

const put = (row: string, at: number, text: string) => row.slice(0, at - 1) + text + row.slice(at - 1 + text.length);
const n = (v: number | bigint | string, width: number) => String(v).padStart(width, "0");
const ODFI = "12100035", BANK = "021000021", OTHER = "121042882";
interface E { code: string; amount: number; bank?: string; name?: string; addenda?: ((trace: string) => string)[]; indicator?: string; trace?: string; ctx?: string }
interface B { entries: E[]; sec?: string; service?: string; number?: number }
const blank = " ".repeat(94);
function entry(e: E, trace: string) {
  let row = put(blank, 1, `6${e.code}${e.bank ?? BANK}`);
  row = put(put(put(row, 13, "0012345"), 30, n(e.amount, 10)), 40, "W1");
  row = put(row, 55, (e.ctx ?? e.name ?? "ANA WORKER").padEnd(22).slice(0, 22));
  return put(put(row, 79, e.indicator ?? (e.addenda?.length ? "1" : "0")), 80, trace);
}
const pay05 = (seq = 1) => (trace: string) => put(put(put(blank, 1, "705PAYMENT"), 84, n(seq, 4)), 88, trace.slice(8));
const back = (code: string, extra: [number, string][] = []) => (trace: string) =>
  extra.reduce((row, [at, text]) => put(row, at, text), put(put(put(put(blank, 1, `7${code[0] === "C" ? "98" : "99"}${code}`), 7, "121000350000001"), 28, "02100002"), 80, trace));
function file(batches: B[]) {
  const rows = [put(put(put(put(blank, 1, "101 121000358 121000358"), 24, "2612211600A"), 35, "094101"), 41, "BANK")];
  const all = { count: 0, hash: 0n, debit: 0, credit: 0 };
  batches.forEach((b, i) => {
    const service = b.service ?? "220", tail = ODFI + n(b.number ?? i + 1, 7);
    rows.push(put(put(put(put(put(blank, 1, `5${service}STAFFING CO`), 41, "1123456789"), 51, `${b.sec ?? "PPD"}PAYROLL`), 70, "261224"), 79, `1${tail}`));
    const t = { count: 0, hash: 0n, debit: 0, credit: 0 };
    b.entries.forEach((e, j) => {
      const trace = e.trace ?? ODFI + n(j + 1, 7);
      rows.push(entry(e, trace), ...(e.addenda ?? []).map((make) => make(trace)));
      t.count += 1 + (e.addenda?.length ?? 0);
      t.hash += BigInt((e.bank ?? BANK).slice(0, 8));
      t[/[6-9]$/.test(e.code) ? "debit" : "credit"] += e.amount;
    });
    rows.push(put(put(put(blank, 1, `8${service}${n(t.count, 6)}${n(t.hash % 10_000_000_000n, 10)}${n(t.debit, 12)}${n(t.credit, 12)}`), 45, "1123456789"), 80, tail));
    all.count += t.count; all.hash += t.hash; all.debit += t.debit; all.credit += t.credit;
  });
  const blocks = Math.ceil((rows.length + 1) / 10);
  rows.push(put(blank, 1, `9${n(batches.length, 6)}${n(blocks, 6)}${n(all.count, 8)}${n(all.hash % 10_000_000_000n, 10)}${n(all.debit, 12)}${n(all.credit, 12)}`));
  while (rows.length % 10) rows.push("9".repeat(94));
  return rows;
}
const checks = (rows: string[], end = "\n") => [...new Set(O.validateNachaFile(rows.join("\n") + end).violations.map((v) => v.check))].sort();
const edit = (rows: string[], line: number, at: number, text: string) => rows.map((row, i) => i === line ? put(row, at, text) : row);
const base = () => file([{ entries: [{ code: "22", amount: 12345 }, { code: "32", amount: 500, bank: OTHER }] }]);

test("good files of every record type are clean", () => {
  assert.deepEqual(checks(base()), []);
  assert.deepEqual(checks(base(), ""), []);
  const link: [number, string][] = [[39, "021000020000009"], [54, "123"], [57, "01"]];
  const contested: [number, string][] = [...link, [22, "261222"], [36, "357"], [59, "121000350000007"], [74, "358"], [77, "68"]];
  for (const batches of [
    [{ entries: [{ code: "23", amount: 0 }] }], [{ service: "200", entries: [{ code: "22", amount: 1 }, { code: "27", amount: 1 }] }],
    [{ service: "225", entries: [{ code: "37", amount: 9 }] }], [{ sec: "CCD", entries: [{ code: "24", amount: 0, addenda: [pay05()] }] }],
    [{ sec: "CTX", entries: [{ code: "22", amount: 5, ctx: "0002CLIENT", addenda: [pay05(1), pay05(2)] }] }],
    [{ entries: [{ code: "21", amount: 700, addenda: [back("R01")] }] }], [{ entries: [{ code: "21", amount: 700, addenda: [back("R15", [[22, "261201"]])] }] }],
    [{ entries: [{ code: "21", amount: 700, addenda: [back("R68", link)] }] }], [{ entries: [{ code: "21", amount: 700, addenda: [back("R73", contested)] }] }],
    [{ sec: "COR", entries: [{ code: "21", amount: 0, addenda: [back("C01", [[36, "987654"]])] }] }],
    [{ sec: "COR", entries: [{ code: "21", amount: 0, addenda: [back("C61", [[36, "987654"], [65, "C01"], [68, "0000001"]])] }] }],
    [{ entries: [{ code: "22", amount: 1 }] }, { entries: [{ code: "22", amount: 1 }] }],
  ] satisfies B[][]) assert.deepEqual(checks(file(batches)), [], JSON.stringify(batches[0]!.entries[0]!.code));
});

test("a file that fills its block has no padding", () => {
  const six = file([{ entries: Array.from({ length: 6 }, () => ({ code: "22", amount: 1 })) }]);
  assert.equal(six.length, 10);
  assert.deepEqual(checks(six), []);
  assert.deepEqual(checks([...six, ...Array<string>(10).fill("9".repeat(94))]), ["N38"]);
});

const one = (e: Partial<E>, b: Partial<B> = {}) => file([{ ...b, entries: [{ code: "22", amount: 100, ...e }] }]);
const corrupt: Record<string, () => string[]> = {
  N01: () => base().map((row, i) => i === 2 ? `${row} ` : row),
  N02: () => edit(base(), 2, 60, "\u00e9"),
  N03: () => base().slice(0, -1),
  N04: () => { const rows = base(); return [rows[0]!, ...rows]; },
  N05: () => edit(base(), 0, 2, "02"), N06: () => edit(base(), 0, 35, "080101"), N07: () => edit(base(), 0, 13, "9"),
  N08: () => edit(base(), 0, 24, "261332"), N09: () => edit(base(), 0, 34, "a"),
  N10: () => { const rows = base(); return [...rows.slice(0, 4), ...rows.slice(5)]; },
  N11: () => edit(base(), 1, 2, "221"), N12: () => edit(base(), 4, 45, "9"), N13: () => edit(base(), 1, 51, "XYZ"),
  N14: () => edit(base(), 1, 70, "260230"), N15: () => edit(base(), 1, 79, "7"),
  N16: () => file([{ number: 2, entries: [{ code: "22", amount: 1 }] }, { number: 2, entries: [{ code: "22", amount: 1 }] }]),
  N17: () => edit(base(), 2, 2, "25"), N18: () => edit(base(), 2, 12, "2"), N19: () => edit(base(), 2, 30, "00000X2345"),
  N20: () => one({ code: "23", amount: 1 }), N21: () => one({ code: "24", amount: 0 }), N22: () => one({ amount: 0 }),
  N23: () => one({ name: "" }), N24: () => edit(base(), 2, 13, " ".repeat(17)), N25: () => edit(base(), 2, 79, "2"),
  N26: () => one({ addenda: [pay05()], indicator: "0" }), N27: () => one({ code: "21", addenda: [back("Q01")] }),
  N28: () => one({ addenda: [pay05(4)] }), N29: () => one({ addenda: [pay05(1), pay05(2)] }),
  N30: () => file([{ entries: [{ code: "22", amount: 1, trace: `${ODFI}0000002` }, { code: "22", amount: 1, trace: `${ODFI}0000001` }] }]),
  N31: () => one({ trace: "021000020000001" }),
  N32: () => file([{ entries: [{ code: "22", amount: 1 }, { code: "21", amount: 1, addenda: [back("R01")] }] }]),
  N33: () => one({}, { service: "225" }), N34: () => edit(base(), 4, 5, "000009"), N35: () => edit(base(), 4, 11, "0000000001"),
  N36: () => edit(base(), 4, 33, "000000000001"), N37: () => edit(base(), 5, 8, "000002"),
  N38: () => edit(base(), 7, 94, "8"),
};
test("all 38 rules fire on their own corruption", () => {
  assert.equal(Object.keys(corrupt).length, 38);
  for (const [rule, make] of Object.entries(corrupt)) assert.ok(checks(make()).includes(rule), `${rule}: got ${checks(make()).join()}`);
});
test("a single corrupted field names only its own rule", () => {
  for (const rule of ["N05", "N06", "N07", "N08", "N09", "N14", "N15", "N16", "N20", "N21", "N22", "N23", "N24", "N28", "N30", "N31", "N32", "N34", "N35", "N36", "N37", "N38"])
    assert.deepEqual(checks(corrupt[rule]!()), [rule]);
});
test("a bank file must match the fixture's transaction codes and entry class exactly", () => {
  const says = (rows: string[]) => O.achEntries(O.nacha(rows.join("\n") + "\n")).map(O.achLine);
  const want = [O.achDeposit("checking", BANK, "0012345", 12345n), O.achDeposit("savings", OTHER, "0012345", 500n)].map(O.achLine);
  assert.deepEqual(want, ["PPD:22:021000021:0012345:123.45", "PPD:32:121042882:0012345:5.00"]);
  assert.deepEqual(says(base()), want);
  assert.deepEqual(says(file([{ entries: [{ code: "23", amount: 0 }, { code: "33", amount: 0 }] }])),
    (["checking", "savings"] as const).map((type) => O.achLine(O.achDeposit(type, BANK, "0012345", null))));
  // Each of these is a well-formed file. Only the fixture knows that it is the wrong one.
  const wrong = { "22 PPD as 32 PPD": edit(base(), 2, 2, "32"), "32 PPD as 22 PPD": edit(base(), 3, 2, "22"),
    "22 CCD": edit(base(), 1, 51, "CCD"), "22 TEL": edit(base(), 1, 51, "TEL") };
  for (const [name, rows] of Object.entries(wrong)) {
    assert.deepEqual(checks(rows), [], name);
    assert.notDeepEqual(says(rows), want, name);
  }
});
test("a COR entry must carry a 98 notice of change", () => {
  const cor = (e: Partial<E>) => checks(one({ amount: 0, ...e }, { sec: "COR" }));
  assert.deepEqual(cor({ code: "21", addenda: [back("C01", [[36, "987654"]])] }), []);
  assert.deepEqual(cor({}), ["N27"], "22 for $0.00 and no addendum");
  assert.ok(cor({ code: "21" }).includes("N27"), "21 for $0.00 and no addendum");
  assert.ok(cor({ addenda: [pay05()] }).includes("N27"), "a payment note is not a notice");
  assert.ok(cor({ code: "21", addenda: [back("R01")] }).includes("N27"), "a return is not a notice");
  assert.ok(cor({ code: "21", addenda: [back("C01")] }).includes("N27"), "a notice without the corrected data");
});
test("an all-zero routing number, a wrong digit, a two-block-wide hash and a full amount", () => {
  assert.ok(checks(one({ bank: "000000000" })).includes("N18"));
  assert.equal(O.routingCheckDigit("02100002"), 1);
  const heavy = file([{ entries: Array.from({ length: 150 }, () => ({ code: "22", amount: 9_999_999_999, bank: "986543217".replace(/.$/, String(O.routingCheckDigit("98654321"))) })) }]);
  assert.deepEqual(checks(heavy), ["N36", "N37"], "150 maximum entries exceed the 12-digit control limit, and the hash still wraps cleanly");
});

const eq = (actual: O.Q, expected: string) => assert.deepEqual(actual, O.q(expected));
test("wage rules against hand-worked cases", () => {
  assert.deepEqual([[21n, 2n], [-21n, 2n], [104n, 10n], [1n, 2n], [0n, 3n]].map(([a, b]) => O.halfUp(a!, b!)), [11n, -11n, 10n, 1n, 0n]);
  // $80 over 40 non-overtime hours is $2.00; 5 h at 3.00 and 2 h at 4.00. As a production bonus over 47 h: 80/47 × 4.5.
  eq(O.caFlatBonusPremium(O.q(80), O.q(40), O.q(5), O.q(2)), "23");
  assert.deepEqual(O.caProductionBonusPremium(O.q(80), O.q(47 * 60), O.q(5), O.q(2)), O.divided(O.q(360), O.q(47)));
  eq(O.ferraPremium({ wages: O.q(800), production: O.q(40), flat: O.q(80), hours: O.q(40), nonOvertime: O.q(40) }, 2), "46");
  const meal = (after: number, minutes: number, shift = 480) => O.donohueMealOwed(shift, [{ after, minutes }]);
  assert.deepEqual([meal(300, 30), meal(301, 30), meal(300, 29), meal(240, 30, 601), O.donohueMealOwed(300, [])], [false, true, true, true, false]);
  assert.equal(O.breakPremiumsOwed([{ meals: 2, rests: 3 }, { meals: 0, rests: 1 }, { meals: 0, rests: 0 }]), 3);
  const run = (from: string) => Array.from({ length: 7 }, (_, i) => O.nextDay(from, i));
  assert.equal(O.mendozaSeventhDay(run("2026-12-14"), "2026-12-20"), true);
  assert.equal(O.mendozaSeventhDay(run("2026-12-16"), "2026-12-20"), false);
  const day = (h: number, o: number, d = 0) => ({ hours: O.q(h), overtime: O.q(o), double: O.q(d) });
  const week = O.withoutPyramiding([day(10, 2), day(10, 2), day(10, 2), day(10, 2), day(10, 2), day(6, 0)]);
  assert.deepEqual([week.regular, week.overtime], [O.q(40), O.q(16)]);
  const db = O.davisBacon({ prevailing: O.q(30), actual: O.q(28), cashFringe: O.q(10), regular: O.q(40), overtime: O.q(4) });
  assert.deepEqual([db.base, db.overtime, db.total], [O.q(30), O.q(220), O.q(1820)]);
});
test("a refused credit leaves what was credited so far unchanged", () => {
  const issued: O.CreditLine[] = [{ id: "a", amount: 200_000n, tax: 14_500n, credited: 0n, returned: 0n }], before = structuredClone(issued);
  const refused = O.creditByLine(issued, 5_000n);
  assert.deepEqual(issued, before, "a prediction alone changes nothing");
  // $50.00 at 7.25% is $3.625, so $3.63. Had the refused credit stayed, the next would be 7.25 - 3.63 = $3.62.
  assert.equal(O.creditByLine(issued, 5_000n).tax, 363n);
  assert.equal(O.creditByLine(refused.lines, 5_000n).tax, 362n);
});
test("a credit is split over the lines, and each line rounds its own tax", () => {
  const line = (id: string, amount: bigint, tax: bigint): O.CreditLine => ({ id, amount, tax, credited: 0n, returned: 0n });
  const lines = [line("a", 200_000n, 12_000n), line("b", 200_000n, 12_000n), line("c", 15_000n, 900n)];
  const first = O.creditByLine(lines, 5_000n);
  assert.deepEqual([first.tax, first.lines.map((l) => l.credited), first.lines.map((l) => l.returned)], [301n, [2_410n, 2_409n, 181n], [145n, 145n, 11n]]);
  const rest = O.creditByLine(first.lines, 410_000n);
  assert.equal(first.tax + rest.tax, 24_900n, "the whole invoice returns the whole tax");
  assert.deepEqual(O.creditByLine(lines, 5_000n, "c").lines.map((l) => l.credited), [0n, 0n, 5_000n]);
});
