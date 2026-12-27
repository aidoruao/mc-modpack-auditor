import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";

/**
 * Minimal gzip-compressed NBT reader (Minecraft level.dat / playerdata / scoreboard).
 * Deterministic, dependency-free; reads the big-endian tags 1-12 and the named root compound.
 */

export type NbtValue = number | string | Buffer | NbtValue[] | { [key: string]: NbtValue };

export function readNbt(data: Buffer): { name: string; value: NbtValue } {
  let pos = 0;
  const u = (n: number): number => {
    const v = data.readUIntBE(pos, n);
    pos += n;
    return v;
  };
  const i = (n: number): number => {
    const v = data.readIntBE(pos, n);
    pos += n;
    return v;
  };
  const str = (): string => {
    const n = u(2);
    const s = data.subarray(pos, pos + n).toString("utf8");
    pos += n;
    return s;
  };
  const payload = (t: number): NbtValue => {
    switch (t) {
      case 1:
        return i(1);
      case 2:
        return i(2);
      case 3:
        return i(4);
      case 4: {
        const v = Number(data.readBigInt64BE(pos));
        pos += 8;
        return v;
      }
      case 5: {
        const v = data.readFloatBE(pos);
        pos += 4;
        return v;
      }
      case 6: {
        const v = data.readDoubleBE(pos);
        pos += 8;
        return v;
      }
      case 7: {
        const n = i(4);
        const v = data.subarray(pos, pos + n);
        pos += n;
        return v;
      }
      case 8:
        return str();
      case 9: {
        const et = data.readUInt8(pos);
        pos += 1;
        const n = i(4);
        const out: NbtValue[] = [];
        for (let k = 0; k < n; k += 1) out.push(payload(et));
        return out;
      }
      case 10: {
        const out: { [key: string]: NbtValue } = {};
        for (;;) {
          const tt = data.readUInt8(pos);
          pos += 1;
          if (tt === 0) break;
          const name = str();
          out[name] = payload(tt);
        }
        return out;
      }
      case 11: {
        const n = i(4);
        const out: NbtValue[] = [];
        for (let k = 0; k < n; k += 1) {
          out.push(data.readIntBE(pos, 4));
          pos += 4;
        }
        return out;
      }
      case 12: {
        const n = i(4);
        const out: NbtValue[] = [];
        for (let k = 0; k < n; k += 1) {
          out.push(Number(data.readBigInt64BE(pos)));
          pos += 8;
        }
        return out;
      }
      default:
        throw new Error(`nbt: unknown tag type ${t}`);
    }
  };
  const root = data.readUInt8(pos);
  pos += 1;
  const name = str();
  return { name, value: payload(root) };
}

export function readNbtFile(path: string): { name: string; value: NbtValue } {
  const raw = readFileSync(path);
  const buf = raw.length > 2 && raw[0] === 0x1f && raw[1] === 0x8b ? gunzipSync(raw) : raw;
  return readNbt(buf);
}

export function nbtRecord(value: NbtValue | undefined): { [key: string]: NbtValue } {
  return typeof value === "object" && value !== null && !Array.isArray(value) && !Buffer.isBuffer(value)
    ? (value as { [key: string]: NbtValue })
    : {};
}

export function nbtString(value: NbtValue | undefined): string | null {
  return typeof value === "string" ? value : null;
}

export function nbtNumber(value: NbtValue | undefined): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}
