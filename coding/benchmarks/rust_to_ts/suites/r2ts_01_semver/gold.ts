export type Result<T, E> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: E };

export type PreId =
  | { readonly kind: "Numeric"; readonly value: bigint }
  | { readonly kind: "AlphaNumeric"; readonly value: string };

export interface SemVer {
  readonly major: bigint;
  readonly minor: bigint;
  readonly patch: bigint;
  readonly pre: readonly PreId[];
  readonly build: readonly string[];
}

export type SemVerError =
  | "Empty"
  | "InvalidCore"
  | "LeadingZero"
  | "NumberOverflow"
  | "EmptyPreRelease"
  | "InvalidPreRelease"
  | "EmptyBuild"
  | "InvalidBuild"
  | "InvalidRange";

export type RangeOp = "Exact" | "Gt" | "Gte" | "Lt" | "Lte" | "Caret" | "Tilde";

export interface Comparator {
  readonly op: RangeOp;
  readonly version: SemVer;
}

export interface VersionReq {
  readonly groups: readonly (readonly Comparator[])[];
}

const U64_MAX = 18446744073709551615n;

function isAsciiDigit(ch: number): boolean {
  return ch >= 48 && ch <= 57;
}

function isIdentChar(ch: number): boolean {
  return (
    isAsciiDigit(ch) ||
    (ch >= 65 && ch <= 90) ||
    (ch >= 97 && ch <= 122) ||
    ch === 45
  );
}

function allDigits(s: string): boolean {
  if (s.length === 0) return false;
  for (let i = 0; i < s.length; i += 1) {
    if (!isAsciiDigit(s.charCodeAt(i))) return false;
  }
  return true;
}

function allIdent(s: string): boolean {
  if (s.length === 0) return false;
  for (let i = 0; i < s.length; i += 1) {
    if (!isIdentChar(s.charCodeAt(i))) return false;
  }
  return true;
}

function parseU64Strict(s: string, core: boolean): Result<bigint, SemVerError> {
  if (!allDigits(s)) {
    return { ok: false, error: core ? "InvalidCore" : "InvalidPreRelease" };
  }
  if (s.length > 1 && s.charCodeAt(0) === 48) {
    return { ok: false, error: "LeadingZero" };
  }
  const value = BigInt(s);
  if (value > U64_MAX) {
    return { ok: false, error: "NumberOverflow" };
  }
  return { ok: true, value };
}

function splitOnce(input: string, sep: string): readonly [string, string] | null {
  const idx = input.indexOf(sep);
  if (idx === -1) return null;
  return [input.slice(0, idx), input.slice(idx + sep.length)];
}

export function parseSemver(input: string): Result<SemVer, SemVerError> {
  if (input.length === 0) {
    return { ok: false, error: "Empty" };
  }

  let withoutBuild = input;
  const build: string[] = [];
  const buildSplit = splitOnce(input, "+");
  if (buildSplit !== null) {
    const [left, right] = buildSplit;
    if (right.length === 0) {
      return { ok: false, error: "EmptyBuild" };
    }
    for (const part of right.split(".")) {
      if (!allIdent(part)) {
        return { ok: false, error: "InvalidBuild" };
      }
      build.push(part);
    }
    withoutBuild = left;
  }

  let core = withoutBuild;
  const pre: PreId[] = [];
  const preSplit = splitOnce(withoutBuild, "-");
  if (preSplit !== null) {
    const [left, right] = preSplit;
    if (right.length === 0) {
      return { ok: false, error: "EmptyPreRelease" };
    }
    for (const part of right.split(".")) {
      if (!allIdent(part)) {
        return { ok: false, error: "InvalidPreRelease" };
      }
      if (allDigits(part)) {
        const parsed = parseU64Strict(part, false);
        if (!parsed.ok) return parsed;
        pre.push({ kind: "Numeric", value: parsed.value });
      } else {
        pre.push({ kind: "AlphaNumeric", value: part });
      }
    }
    core = left;
  }

  const nums = core.split(".");
  if (nums.length !== 3) {
    return { ok: false, error: "InvalidCore" };
  }
  const majorS = nums[0];
  const minorS = nums[1];
  const patchS = nums[2];
  if (majorS === undefined || minorS === undefined || patchS === undefined) {
    return { ok: false, error: "InvalidCore" };
  }

  const major = parseU64Strict(majorS, true);
  if (!major.ok) return major;
  const minor = parseU64Strict(minorS, true);
  if (!minor.ok) return minor;
  const patch = parseU64Strict(patchS, true);
  if (!patch.ok) return patch;

  return {
    ok: true,
    value: {
      major: major.value,
      minor: minor.value,
      patch: patch.value,
      pre,
      build,
    },
  };
}

export function formatSemver(version: SemVer): string {
  let out = `${version.major}.${version.minor}.${version.patch}`;
  if (version.pre.length > 0) {
    const preStr = version.pre
      .map((p) => (p.kind === "Numeric" ? p.value.toString() : p.value))
      .join(".");
    out += `-${preStr}`;
  }
  if (version.build.length > 0) {
    out += `+${version.build.join(".")}`;
  }
  return out;
}

function cmpBigInt(a: bigint, b: bigint): -1 | 0 | 1 {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function cmpAscii(a: string, b: string): -1 | 0 | 1 {
  const minLen = Math.min(a.length, b.length);
  for (let i = 0; i < minLen; i += 1) {
    const ca = a.charCodeAt(i);
    const cb = b.charCodeAt(i);
    if (ca < cb) return -1;
    if (ca > cb) return 1;
  }
  if (a.length < b.length) return -1;
  if (a.length > b.length) return 1;
  return 0;
}

function cmpCoreTuple(
  aMaj: bigint,
  aMin: bigint,
  aPat: bigint,
  bMaj: bigint,
  bMin: bigint,
  bPat: bigint,
): -1 | 0 | 1 {
  const c1 = cmpBigInt(aMaj, bMaj);
  if (c1 !== 0) return c1;
  const c2 = cmpBigInt(aMin, bMin);
  if (c2 !== 0) return c2;
  return cmpBigInt(aPat, bPat);
}

export function compareSemver(a: SemVer, b: SemVer): -1 | 0 | 1 {
  const coreOrd = cmpCoreTuple(a.major, a.minor, a.patch, b.major, b.minor, b.patch);
  if (coreOrd !== 0) return coreOrd;

  const aEmpty = a.pre.length === 0;
  const bEmpty = b.pre.length === 0;
  if (aEmpty && bEmpty) return 0;
  if (aEmpty && !bEmpty) return 1;
  if (!aEmpty && bEmpty) return -1;

  const minLen = Math.min(a.pre.length, b.pre.length);
  for (let i = 0; i < minLen; i += 1) {
    const pa = a.pre[i];
    const pb = b.pre[i];
    if (pa === undefined || pb === undefined) break;
    let ord: -1 | 0 | 1;
    if (pa.kind === "Numeric" && pb.kind === "Numeric") {
      ord = cmpBigInt(pa.value, pb.value);
    } else if (pa.kind === "Numeric" && pb.kind === "AlphaNumeric") {
      ord = -1;
    } else if (pa.kind === "AlphaNumeric" && pb.kind === "Numeric") {
      ord = 1;
    } else if (pa.kind === "AlphaNumeric" && pb.kind === "AlphaNumeric") {
      ord = cmpAscii(pa.value, pb.value);
    } else {
      ord = 0;
    }
    if (ord !== 0) return ord;
  }
  if (a.pre.length < b.pre.length) return -1;
  if (a.pre.length > b.pre.length) return 1;
  return 0;
}

function parseComparator(token: string): Result<Comparator, SemVerError> {
  let op: RangeOp;
  let rest: string;
  if (token.startsWith(">=")) {
    op = "Gte";
    rest = token.slice(2);
  } else if (token.startsWith("<=")) {
    op = "Lte";
    rest = token.slice(2);
  } else if (token.startsWith(">")) {
    op = "Gt";
    rest = token.slice(1);
  } else if (token.startsWith("<")) {
    op = "Lt";
    rest = token.slice(1);
  } else if (token.startsWith("^")) {
    op = "Caret";
    rest = token.slice(1);
  } else if (token.startsWith("~")) {
    op = "Tilde";
    rest = token.slice(1);
  } else if (token.startsWith("=")) {
    op = "Exact";
    rest = token.slice(1);
  } else {
    op = "Exact";
    rest = token;
  }
  const version = parseSemver(rest.trim());
  if (!version.ok) return version;
  return { ok: true, value: { op, version: version.value } };
}

export function parseReq(input: string): Result<VersionReq, SemVerError> {
  const trimmed = input.trim();
  if (trimmed.length === 0) {
    return { ok: false, error: "InvalidRange" };
  }
  const groups: Comparator[][] = [];
  for (const rawGroup of trimmed.split("||")) {
    const g = rawGroup.trim();
    if (g.length === 0) {
      return { ok: false, error: "InvalidRange" };
    }
    const comps: Comparator[] = [];
    for (const part of g.split(",")) {
      const p = part.trim();
      if (p.length === 0) {
        return { ok: false, error: "InvalidRange" };
      }
      const parsed = parseComparator(p);
      if (!parsed.ok) return parsed;
      comps.push(parsed.value);
    }
    groups.push(comps);
  }
  return { ok: true, value: { groups } };
}

function matchesComparator(v: SemVer, c: Comparator): boolean {
  switch (c.op) {
    case "Exact":
      return compareSemver(v, c.version) === 0;
    case "Gt":
      return compareSemver(v, c.version) === 1;
    case "Gte":
      return compareSemver(v, c.version) !== -1;
    case "Lt":
      return compareSemver(v, c.version) === -1;
    case "Lte":
      return compareSemver(v, c.version) !== 1;
    case "Caret": {
      if (compareSemver(v, c.version) === -1) return false;
      let umaj: bigint;
      let umin: bigint;
      let upat: bigint;
      if (c.version.major > 0n) {
        if (c.version.major === U64_MAX) return true;
        umaj = c.version.major + 1n;
        umin = 0n;
        upat = 0n;
      } else if (c.version.minor > 0n) {
        if (c.version.minor === U64_MAX) {
          umaj = 1n;
          umin = 0n;
          upat = 0n;
        } else {
          umaj = 0n;
          umin = c.version.minor + 1n;
          upat = 0n;
        }
      } else {
        if (c.version.patch === U64_MAX) {
          umaj = 0n;
          umin = 1n;
          upat = 0n;
        } else {
          umaj = 0n;
          umin = 0n;
          upat = c.version.patch + 1n;
        }
      }
      return cmpCoreTuple(v.major, v.minor, v.patch, umaj, umin, upat) === -1;
    }
    case "Tilde": {
      if (compareSemver(v, c.version) === -1) return false;
      if (c.version.minor < U64_MAX) {
        return cmpCoreTuple(v.major, v.minor, v.patch, c.version.major, c.version.minor + 1n, 0n) === -1;
      }
      if (c.version.major < U64_MAX) {
        return cmpCoreTuple(v.major, v.minor, v.patch, c.version.major + 1n, 0n, 0n) === -1;
      }
      return true;
    }
  }
}

export function matchesReq(version: SemVer, req: VersionReq): boolean {
  return req.groups.some((group) => {
    if (version.pre.length > 0) {
      const allowsPre = group.some(
        (c) =>
          c.version.pre.length > 0 &&
          c.version.major === version.major &&
          c.version.minor === version.minor &&
          c.version.patch === version.patch,
      );
      if (!allowsPre) return false;
    }
    return group.every((c) => matchesComparator(version, c));
  });
}
