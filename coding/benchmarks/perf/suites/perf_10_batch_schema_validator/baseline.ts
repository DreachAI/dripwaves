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

function deepClone(val: unknown): unknown {
  if (val === null || typeof val !== "object") return val;
  return JSON.parse(JSON.stringify(val));
}

function validateNode(
  schema: SchemaNode,
  value: unknown,
  path: string,
  errors: ValidationError[]
): void {
  switch (schema.type) {
    case "null": {
      if (value !== null) errors.push({ path, code: "type" });
      return;
    }
    case "boolean": {
      if (typeof value !== "boolean") errors.push({ path, code: "type" });
      return;
    }
    case "number": {
      if (typeof value !== "number" || !Number.isFinite(value)) {
        errors.push({ path, code: "type" });
        return;
      }
      if (schema.integer && !Number.isInteger(value)) {
        errors.push({ path, code: "integer" });
      }
      if (schema.min !== undefined && value < schema.min) {
        errors.push({ path, code: "min" });
      }
      if (schema.max !== undefined && value > schema.max) {
        errors.push({ path, code: "max" });
      }
      return;
    }
    case "string": {
      if (typeof value !== "string") {
        errors.push({ path, code: "type" });
        return;
      }
      if (schema.minLength !== undefined && value.length < schema.minLength) {
        errors.push({ path, code: "minLength" });
      }
      if (schema.maxLength !== undefined && value.length > schema.maxLength) {
        errors.push({ path, code: "maxLength" });
      }
      if (schema.pattern !== undefined) {
        const re = new RegExp(schema.pattern);
        if (!re.test(value)) errors.push({ path, code: "pattern" });
      }
      if (schema.enum !== undefined && !schema.enum.includes(value)) {
        errors.push({ path, code: "enum" });
      }
      return;
    }
    case "array": {
      if (!Array.isArray(value)) {
        errors.push({ path, code: "type" });
        return;
      }
      if (schema.minItems !== undefined && value.length < schema.minItems) {
        errors.push({ path, code: "minItems" });
      }
      if (schema.maxItems !== undefined && value.length > schema.maxItems) {
        errors.push({ path, code: "maxItems" });
      }
      for (let i = 0; i < value.length; i++) {
        validateNode(schema.items, value[i], `${path}[${i}]`, errors);
      }
      return;
    }
    case "object": {
      if (value === null || typeof value !== "object" || Array.isArray(value)) {
        errors.push({ path, code: "type" });
        return;
      }
      const obj = value as Record<string, unknown>;
      const req = schema.required ?? [];
      for (let i = 0; i < req.length; i++) {
        const key = req[i];
        if (!Object.prototype.hasOwnProperty.call(obj, key) || obj[key] === undefined) {
          errors.push({ path: path.length > 0 ? `${path}.${key}` : key, code: "required" });
        }
      }
      const propKeys = Object.keys(schema.properties);
      for (let i = 0; i < propKeys.length; i++) {
        const key = propKeys[i];
        if (Object.prototype.hasOwnProperty.call(obj, key) && obj[key] !== undefined) {
          validateNode(
            schema.properties[key],
            obj[key],
            path.length > 0 ? `${path}.${key}` : key,
            errors
          );
        }
      }
      if (schema.additionalProperties === false) {
        const objKeys = Object.keys(obj);
        for (let i = 0; i < objKeys.length; i++) {
          const key = objKeys[i];
          if (!Object.prototype.hasOwnProperty.call(schema.properties, key)) {
            errors.push({
              path: path.length > 0 ? `${path}.${key}` : key,
              code: "additionalProperty",
            });
          }
        }
      }
      return;
    }
  }
}

export function compileValidator(schema: SchemaNode): (value: unknown) => ValidationResult {
  return (value: unknown): ValidationResult => {
    const cloned = deepClone(value);
    const errors: ValidationError[] = [];
    validateNode(schema, cloned, "", errors);
    return { valid: errors.length === 0, errors };
  };
}

export function validateBatch(
  schema: SchemaNode,
  payloads: readonly unknown[]
): BatchValidationSummary {
  const validate = compileValidator(schema);
  let validCount = 0;
  let invalidCount = 0;
  let totalErrors = 0;
  let digest = 0x811c9dc5;

  for (let i = 0; i < payloads.length; i++) {
    const res = validate(payloads[i]);
    if (res.valid) {
      validCount++;
    } else {
      invalidCount++;
      totalErrors += res.errors.length;
      digest = Math.imul(digest ^ i, 16777619) >>> 0;
      for (let j = 0; j < res.errors.length; j++) {
        const e = res.errors[j];
        for (let c = 0; c < e.path.length; c++) {
          digest = Math.imul(digest ^ e.path.charCodeAt(c), 16777619) >>> 0;
        }
        for (let c = 0; c < e.code.length; c++) {
          digest = Math.imul(digest ^ e.code.charCodeAt(c), 16777619) >>> 0;
        }
      }
    }
  }

  return { validCount, invalidCount, totalErrors, errorDigest: digest };
}
