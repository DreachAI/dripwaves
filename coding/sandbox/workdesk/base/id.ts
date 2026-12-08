import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";

export const Id = z.uuidv7();
export type Id = z.infer<typeof Id>;
export const ID_MAX = "ffffffff-ffff-7fff-bfff-ffffffffffff";

function shaped(bytes: Buffer): Id {
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x70;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function id(at: Date): Id {
  const bytes = randomBytes(16);
  bytes.writeUIntBE(at.getTime(), 0, 6);
  return shaped(bytes);
}

export function derived(name: string, parent: Id): Id {
  const bytes = createHash("sha256").update(`${name}/${parent}`).digest().subarray(0, 16);
  Buffer.from(parent.replaceAll("-", ""), "hex").copy(bytes, 0, 0, 6);
  return shaped(Buffer.from(bytes));
}
