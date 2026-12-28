import * as ats from "@drip/ats/routes";
import * as backoffice from "@drip/backoffice/routes";
import * as O from "./oracle.ts";

export const ao = ats.operations, bo = backoffice.operations;
/** What the mocked model answers when asked to review a pay run. */
export const AI_REVIEW = "Fixture review: nothing unusual.";
export const MOCK_TAX = 4250n;
export const MOCK_EMPLOYER_TAX = 868n;
export class ProductFault extends Error {}
export const must = <T>(x: T | undefined | null, note: string): NonNullable<T> => {
  if (x === undefined || x === null) throw new Error(`Missing ${note}`);
  return x;
};
const opsModule = (name: string) => name.startsWith("ats.") && !["ats.fees", "ats.wc_hours"].includes(name) ? "ats" : "backoffice";
export const opKey = (name: string, group = "operations") => O.capability(opsModule(name), group, name);
export const fixed = (n: bigint) => O.decimal(n);
export const sorted = (strings: readonly string[]) => [...strings].sort();
