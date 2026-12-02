import { randomBytes } from "node:crypto";

const alphabet = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/** Encode a 48-bit millisecond timestamp followed by 80 random bits. */
export function generateUlid(timestamp: number): string {
  let value = BigInt(timestamp);
  for (const byte of randomBytes(10)) {
    value = (value << 8n) | BigInt(byte);
  }
  let id = "";
  for (let index = 0; index < 26; index += 1) {
    id = alphabet[Number(value & 31n)] + id;
    value >>= 5n;
  }
  return id;
}
