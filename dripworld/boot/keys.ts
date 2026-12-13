import { createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes } from "node:crypto";
import type { SandboxKeys } from "../contract.ts";

const text = () => `dwsbx-${randomBytes(32).toString("hex")}`;
const sid = (prefix: string) => prefix + randomBytes(16).toString("hex");
const mcp = () => `drip_${randomBytes(32).toString("base64url")}`;

export function mintKeys(): SandboxKeys {
  const pair = generateKeyPairSync("rsa", { modulusLength: 3072 });
  return {
    env: {
      SECRET_PUBLIC_KEY: pair.publicKey.export({ format: "der", type: "spki" }).toString("base64"),
      SECRET_PRIVATE_KEY: pair.privateKey.export({ format: "der", type: "pkcs8" }).toString("base64"),
      RECEIPT_MAC_KEY: text(),
      WORKOS_COOKIE_PASSWORD: text(),
      EMAIL_UNSUBSCRIBE_SECRET: text(),
      GOOGLE_CLIENT_ID: text(),
      GOOGLE_CLIENT_SECRET: text(),
      MICROSOFT_CLIENT_ID: text(),
      MICROSOFT_CLIENT_SECRET: text(),
      BLOB_KEY_ID: text(),
      BLOB_SECRET: text(),
      TWILIO_ACCOUNT_SID: sid("AC"),
      TWILIO_API_KEY_SID: sid("SK"),
      TWILIO_TWIML_APP_SID: sid("AP"),
      STORED_TWILIO_KEY_SECRET: text(),
      STORED_TWILIO_AUTH_TOKEN: text(),
      STORED_ANTHROPIC_API_KEY: text(),
      STORED_RIVER_API_KEY: text(),
      STORED_LEADS_DRIPSONAR: text(),
      STORED_BLITZ_API_KEY: text(),
      STORED_QUICKENRICH_API_KEY: text(),
      STORED_FINDYMAIL_API_KEY: text(),
      STORED_LEADMAGIC_API_KEY: text(),
      STORED_LIMADATA_API_KEY: text(),
      STORED_MILLIONVERIFIER_API_KEY: text(),
      STORED_LEADS_K: text(),
      STORED_RESEND_API_KEY: text(),
      STORED_RESEND_INBOUND_API_KEY: text(),
    },
    teammateKeys: [mcp(), mcp(), mcp()],
  };
}

// The manifest is private to a run. Inherited credentials are rejected rather
// than forwarded to Docker, even when they resemble a sandbox credential.
export function validateKeys(keys: SandboxKeys, inherited: Record<string, string | undefined>): void {
  const required = [
    "SECRET_PUBLIC_KEY", "SECRET_PRIVATE_KEY", "RECEIPT_MAC_KEY", "WORKOS_COOKIE_PASSWORD",
    "EMAIL_UNSUBSCRIBE_SECRET", "GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "MICROSOFT_CLIENT_ID", "MICROSOFT_CLIENT_SECRET",
    "BLOB_KEY_ID", "BLOB_SECRET", "TWILIO_ACCOUNT_SID", "TWILIO_API_KEY_SID", "TWILIO_TWIML_APP_SID",
    "STORED_TWILIO_KEY_SECRET", "STORED_TWILIO_AUTH_TOKEN", "STORED_ANTHROPIC_API_KEY",
    "STORED_RIVER_API_KEY", "STORED_LEADS_DRIPSONAR", "STORED_BLITZ_API_KEY",
    "STORED_QUICKENRICH_API_KEY", "STORED_FINDYMAIL_API_KEY", "STORED_LEADMAGIC_API_KEY",
    "STORED_LIMADATA_API_KEY", "STORED_MILLIONVERIFIER_API_KEY", "STORED_LEADS_K",
    "STORED_RESEND_API_KEY", "STORED_RESEND_INBOUND_API_KEY",
  ];
  if (Object.keys(keys.env).length !== required.length || required.some((name) => !keys.env[name])) {
    throw new Error("invalid sandbox manifest");
  }
  for (const [name, value] of Object.entries(inherited)) {
    if (value !== undefined && (name === "KEY_VAULT_URL" || name === "IDENTITY_ENDPOINT")) throw new Error(`unsafe environment: ${name}`);
    if (!value) continue;
    if (/^(STORED_|SECRET_|TWILIO_|GOOGLE_CLIENT_|MICROSOFT_CLIENT_|BLOB_(KEY_ID|SECRET)$|WORKOS_|RECEIPT_MAC_KEY$)/.test(name) ||
        /(^|_)(API_KEY|SECRET|TOKEN|PASSWORD)$/.test(name)) {
      throw new Error(`unsafe environment: ${name}`);
    }
  }
  for (const [name, value] of Object.entries(keys.env)) {
    if (!required.includes(name)) throw new Error("unknown sandbox credential");
    if (name.startsWith("SECRET_")) continue;
    const prefix = name === "TWILIO_ACCOUNT_SID" ? "AC" : name === "TWILIO_API_KEY_SID" ? "SK" :
      name === "TWILIO_TWIML_APP_SID" ? "AP" : null;
    if (prefix ? !new RegExp(`^${prefix}[0-9a-f]{32}$`).test(value) : !/^dwsbx-[0-9a-f]{64}$/.test(value)) {
      throw new Error(`invalid sandbox credential: ${name}`);
    }
  }
  if (keys.teammateKeys.length !== 3 || new Set(keys.teammateKeys).size !== 3 ||
      keys.teammateKeys.some((key) => !/^drip_[A-Za-z0-9_-]{43}$/.test(key))) {
    throw new Error("invalid sandbox teammate keys");
  }
  const privateKey = createPrivateKey({ key: Buffer.from(keys.env.SECRET_PRIVATE_KEY, "base64"), type: "pkcs8", format: "der" });
  const publicKey = createPublicKey({ key: Buffer.from(keys.env.SECRET_PUBLIC_KEY, "base64"), type: "spki", format: "der" });
  if (privateKey.asymmetricKeyType !== "rsa" || (privateKey.asymmetricKeyDetails?.modulusLength ?? 0) < 2048 ||
      !createPublicKey(privateKey).export({ type: "spki", format: "der" }).equals(publicKey.export({ type: "spki", format: "der" }))) {
    throw new Error("invalid sandbox sealing pair");
  }
}
