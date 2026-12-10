export type SchemaNode =
  | {
      readonly type: "string";
      readonly minLength?: number;
      readonly maxLength?: number;
      readonly pattern?: string;
      readonly enum?: readonly string[];
    }
  | {
      readonly type: "number";
      readonly integer?: boolean;
      readonly min?: number;
      readonly max?: number;
    }
  | { readonly type: "boolean" }
  | { readonly type: "null" }
  | {
      readonly type: "array";
      readonly items: SchemaNode;
      readonly minItems?: number;
      readonly maxItems?: number;
    }
  | {
      readonly type: "object";
      readonly properties: Readonly<Record<string, SchemaNode>>;
      readonly required?: readonly string[];
      readonly additionalProperties?: boolean;
    };

export interface ValidationError {
  readonly path: string;
  readonly code: string;
}

export interface ValidationResult {
  readonly valid: boolean;
  readonly errors: ValidationError[];
}

export interface BatchValidationSummary {
  readonly validCount: number;
  readonly invalidCount: number;
  readonly totalErrors: number;
  readonly errorDigest: number;
}

type FastCheck = (value: unknown) => boolean;
type ErrorCollector = (value: unknown, path: string, errors: ValidationError[]) => void;

const hasOwn = Object.prototype.hasOwnProperty;

/**
 * Emits flat, zero-closure inline JS statements for fast-path validation.
 */
function emitFastStatements(
  schema: SchemaNode,
  expr: string,
  out: string[],
  envRegexes: RegExp[],
  envSets: Set<string>[],
  idRef: { n: number }
): void {
  switch (schema.type) {
    case "null":
      out.push(`if (${expr} !== null) return false;`);
      return;
    case "boolean":
      out.push(`if (typeof ${expr} !== "boolean") return false;`);
      return;
    case "number": {
      const v = `v${idRef.n++}`;
      out.push(`const ${v} = ${expr};`);
      out.push(`if (typeof ${v} !== "number" || !Number.isFinite(${v})) return false;`);
      if (schema.integer) out.push(`if (!Number.isInteger(${v})) return false;`);
      if (schema.min !== undefined) out.push(`if (${v} < ${schema.min}) return false;`);
      if (schema.max !== undefined) out.push(`if (${v} > ${schema.max}) return false;`);
      return;
    }
    case "string": {
      const v = `v${idRef.n++}`;
      out.push(`const ${v} = ${expr};`);
      out.push(`if (typeof ${v} !== "string") return false;`);
      if (schema.minLength !== undefined) out.push(`if (${v}.length < ${schema.minLength}) return false;`);
      if (schema.maxLength !== undefined) out.push(`if (${v}.length > ${schema.maxLength}) return false;`);
      if (schema.pattern !== undefined) {
        const rIdx = envRegexes.length;
        envRegexes.push(new RegExp(schema.pattern));
        out.push(`if (!R[${rIdx}].test(${v})) return false;`);
      }
      if (schema.enum !== undefined) {
        if (schema.enum.length <= 5) {
          const alts = schema.enum.map((e) => `${v} !== ${JSON.stringify(e)}`).join(" && ");
          out.push(`if (${alts}) return false;`);
        } else {
          const sIdx = envSets.length;
          envSets.push(new Set(schema.enum));
          out.push(`if (!S[${sIdx}].has(${v})) return false;`);
        }
      }
      return;
    }
    case "array": {
      const v = `v${idRef.n++}`;
      const i = `i${idRef.n++}`;
      const len = `l${idRef.n++}`;
      out.push(`const ${v} = ${expr};`);
      out.push(`if (!Array.isArray(${v})) return false;`);
      out.push(`const ${len} = ${v}.length;`);
      if (schema.minItems !== undefined) out.push(`if (${len} < ${schema.minItems}) return false;`);
      if (schema.maxItems !== undefined) out.push(`if (${len} > ${schema.maxItems}) return false;`);
      out.push(`for (let ${i} = 0; ${i} < ${len}; ${i}++) {`);
      emitFastStatements(schema.items, `${v}[${i}]`, out, envRegexes, envSets, idRef);
      out.push(`}`);
      return;
    }
    case "object": {
      const v = `v${idRef.n++}`;
      const reqSet = new Set(schema.required ?? []);
      const propKeys = Object.keys(schema.properties);
      const forbidExtra = schema.additionalProperties === false;

      out.push(`const ${v} = ${expr};`);
      out.push(`if (${v} === null || typeof ${v} !== "object" || Array.isArray(${v})) return false;`);
      const seenVar = forbidExtra ? `s${idRef.n++}` : "";
      if (forbidExtra) out.push(`let ${seenVar} = 0;`);

      for (let idx = 0; idx < propKeys.length; idx++) {
        const key = propKeys[idx];
        const lit = JSON.stringify(key);
        const pv = `p${idRef.n++}`;
        out.push(`const ${pv} = ${v}[${lit}];`);
        if (reqSet.has(key)) {
          out.push(`if (${pv} === undefined || !hasOwn.call(${v}, ${lit})) return false;`);
          if (forbidExtra) out.push(`${seenVar}++;`);
          emitFastStatements(schema.properties[key], pv, out, envRegexes, envSets, idRef);
        } else if (forbidExtra) {
          out.push(`if (${pv} !== undefined) {`);
          out.push(`if (!hasOwn.call(${v}, ${lit})) return false;`);
          out.push(`${seenVar}++;`);
          emitFastStatements(schema.properties[key], pv, out, envRegexes, envSets, idRef);
          out.push(`} else if (hasOwn.call(${v}, ${lit})) { ${seenVar}++; }`);
        } else {
          out.push(`if (${pv} !== undefined && hasOwn.call(${v}, ${lit})) {`);
          emitFastStatements(schema.properties[key], pv, out, envRegexes, envSets, idRef);
          out.push(`}`);
        }
      }

      for (const rk of reqSet) {
        if (!hasOwn.call(schema.properties, rk)) {
          const lit = JSON.stringify(rk);
          out.push(`if (${v}[${lit}] === undefined || !hasOwn.call(${v}, ${lit})) return false;`);
        }
      }

      if (forbidExtra) {
        const kVar = `k${idRef.n++}`;
        const cVar = `c${idRef.n++}`;
        out.push(`let ${cVar} = 0;`);
        out.push(`for (const ${kVar} in ${v}) { if (hasOwn.call(${v}, ${kVar})) ${cVar}++; }`);
        out.push(`if (${cVar} !== ${seenVar}) return false;`);
      }
      return;
    }
  }
}

function buildFastCheck(schema: SchemaNode): FastCheck {
  const regexes: RegExp[] = [];
  const sets: Set<string>[] = [];
  const stmts: string[] = [];
  emitFastStatements(schema, "root", stmts, regexes, sets, { n: 0 });
  stmts.push("return true;");
  const fnBody = `"use strict"; return function fastCheck(root) {\n${stmts.join("\n")}\n};`;
  // Generated code is untyped by nature; FastCheck is the contract its source above is written to.
  const factory = new Function("R", "S", "hasOwn", fnBody);
  const check: FastCheck = factory(regexes, sets, hasOwn);
  return check;
}

function compileCollector(schema: SchemaNode): ErrorCollector {
  switch (schema.type) {
    case "null":
      return (v, path, errors) => {
        if (v !== null) errors.push({ path, code: "type" });
      };
    case "boolean":
      return (v, path, errors) => {
        if (typeof v !== "boolean") errors.push({ path, code: "type" });
      };
    case "number": {
      const checkInt = schema.integer === true;
      const min = schema.min;
      const max = schema.max;
      return (v, path, errors) => {
        if (typeof v !== "number" || !Number.isFinite(v)) {
          errors.push({ path, code: "type" });
          return;
        }
        if (checkInt && !Number.isInteger(v)) errors.push({ path, code: "integer" });
        if (min !== undefined && v < min) errors.push({ path, code: "min" });
        if (max !== undefined && v > max) errors.push({ path, code: "max" });
      };
    }
    case "string": {
      const minLen = schema.minLength;
      const maxLen = schema.maxLength;
      const re = schema.pattern !== undefined ? new RegExp(schema.pattern) : null;
      const enumSet = schema.enum !== undefined ? new Set<string>(schema.enum) : null;
      return (v, path, errors) => {
        if (typeof v !== "string") {
          errors.push({ path, code: "type" });
          return;
        }
        if (minLen !== undefined && v.length < minLen) errors.push({ path, code: "minLength" });
        if (maxLen !== undefined && v.length > maxLen) errors.push({ path, code: "maxLength" });
        if (re !== null && !re.test(v)) errors.push({ path, code: "pattern" });
        if (enumSet !== null && !enumSet.has(v)) errors.push({ path, code: "enum" });
      };
    }
    case "array": {
      const itemCol = compileCollector(schema.items);
      const minItems = schema.minItems;
      const maxItems = schema.maxItems;
      return (v, path, errors) => {
        if (!Array.isArray(v)) {
          errors.push({ path, code: "type" });
          return;
        }
        if (minItems !== undefined && v.length < minItems) errors.push({ path, code: "minItems" });
        if (maxItems !== undefined && v.length > maxItems) errors.push({ path, code: "maxItems" });
        for (let i = 0; i < v.length; i++) {
          itemCol(v[i], `${path}[${i}]`, errors);
        }
      };
    }
    case "object": {
      const propNames = Object.keys(schema.properties);
      const propCols = propNames.map((k) => compileCollector(schema.properties[k]));
      const req = schema.required ?? [];
      const allowed = schema.additionalProperties === false ? new Set(propNames) : null;
      return (v, path, errors) => {
        if (v === null || typeof v !== "object" || Array.isArray(v)) {
          errors.push({ path, code: "type" });
          return;
        }
        const obj = v as Record<string, unknown>;
        const prefix = path.length > 0 ? path + "." : "";
        for (let i = 0; i < req.length; i++) {
          const k = req[i];
          if (!hasOwn.call(obj, k) || obj[k] === undefined) {
            errors.push({ path: prefix + k, code: "required" });
          }
        }
        for (let i = 0; i < propNames.length; i++) {
          const k = propNames[i];
          if (hasOwn.call(obj, k) && obj[k] !== undefined) {
            propCols[i](obj[k], prefix + k, errors);
          }
        }
        if (allowed !== null) {
          for (const k in obj) {
            if (hasOwn.call(obj, k) && !allowed.has(k)) {
              errors.push({ path: prefix + k, code: "additionalProperty" });
            }
          }
        }
      };
    }
  }
}

export function compileValidator(schema: SchemaNode): (value: unknown) => ValidationResult {
  const fast = buildFastCheck(schema);
  const collect = compileCollector(schema);

  return (value: unknown): ValidationResult => {
    if (fast(value)) {
      return { valid: true, errors: [] };
    }
    const errors: ValidationError[] = [];
    collect(value, "", errors);
    return { valid: errors.length === 0, errors };
  };
}

export function validateBatch(
  schema: SchemaNode,
  payloads: readonly unknown[]
): BatchValidationSummary {
  const fast = buildFastCheck(schema);
  const collect = compileCollector(schema);

  let validCount = 0;
  let invalidCount = 0;
  let totalErrors = 0;
  let digest = 0x811c9dc5;
  const errBuf: ValidationError[] = [];

  for (let i = 0; i < payloads.length; i++) {
    const p = payloads[i];
    if (fast(p)) {
      validCount++;
    } else {
      errBuf.length = 0;
      collect(p, "", errBuf);
      if (errBuf.length === 0) {
        validCount++;
      } else {
        invalidCount++;
        totalErrors += errBuf.length;
        digest = Math.imul(digest ^ i, 16777619) >>> 0;
        for (let j = 0; j < errBuf.length; j++) {
          const e = errBuf[j];
          const ep = e.path;
          for (let c = 0; c < ep.length; c++) {
            digest = Math.imul(digest ^ ep.charCodeAt(c), 16777619) >>> 0;
          }
          const ec = e.code;
          for (let c = 0; c < ec.length; c++) {
            digest = Math.imul(digest ^ ec.charCodeAt(c), 16777619) >>> 0;
          }
        }
      }
    }
  }

  return { validCount, invalidCount, totalErrors, errorDigest: digest };
}
