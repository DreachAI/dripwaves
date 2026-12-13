import { connect } from "node:net";
import { networkInterfaces } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

export async function assertIsolation() {
  if (Object.values(networkInterfaces()).flat().some((address) => address && !address.internal)) {
    throw new Error("non-loopback network interface in world namespace");
  }
  for (const host of ["192.0.2.1", "172.17.0.1"]) {
    await new Promise((done, fail) => {
      const socket = connect({ host, port: 443 });
      socket.setTimeout(2000, () => { socket.destroy(); fail(new Error("network isolation probe timed out")); });
      socket.once("error", () => { socket.destroy(); done(); });
      socket.once("connect", () => { socket.destroy(); fail(new Error("network isolation probe connected")); });
    });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  assertIsolation().catch((error) => { console.error(error.message); process.exitCode = 1; });
}
