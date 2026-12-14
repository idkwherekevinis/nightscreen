import os from "os"

/** Addresses other devices on the network can use to reach this machine. */
export function lanAddresses(): string[] {
  const out: string[] = []
  for (const list of Object.values(os.networkInterfaces())) {
    for (const addr of list ?? []) {
      if (addr.family === "IPv4" && !addr.internal) out.push(addr.address)
    }
  }
  return out
}
