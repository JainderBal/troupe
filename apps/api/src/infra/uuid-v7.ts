import { randomFillSync } from 'node:crypto';
import type { IdGenerator } from '../ports/ids.js';

const RANDOM_BITS = 74n; // 12 bits rand_a + 62 bits rand_b
const RANDOM_MASK = (1n << RANDOM_BITS) - 1n;

function randomBits74(): bigint {
  const bytes = randomFillSync(new Uint8Array(10)); // 80 bits, masked to 74
  let value = 0n;
  for (const byte of bytes) value = (value << 8n) | BigInt(byte);
  return value & RANDOM_MASK;
}

/** Formats a 48-bit millisecond timestamp and 74 random bits as an RFC 9562 UUIDv7 string. */
export function formatUuidV7(timestampMs: number, random74: bigint): string {
  const randA = (random74 >> 62n) & 0xfffn;
  const randB = random74 & ((1n << 62n) - 1n);
  const value =
    (BigInt(timestampMs) << 80n) | // unix_ts_ms: 48 bits
    (0x7n << 76n) | // ver: 4 bits
    (randA << 64n) | // rand_a: 12 bits
    (0x2n << 62n) | // var: 2 bits (10)
    randB; // rand_b: 62 bits
  const hex = value.toString(16).padStart(32, '0');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** Reads the creation time back out of a UUIDv7. */
export function uuidV7Timestamp(id: string): number {
  return Number.parseInt(id.replaceAll('-', '').slice(0, 12), 16);
}

/**
 * Time-ordered UUIDv7 ids (RFC 9562), monotonic within one process: ids created in the same
 * millisecond (or after the clock steps back) continue from the previous id's random bits + 1,
 * so ids sort in creation order both as strings and as Postgres `uuid` values.
 */
export class UuidV7Generator implements IdGenerator {
  private lastTimestamp = -1;
  private lastRandom = 0n;
  private readonly nowMs: () => number;

  constructor(nowMs: () => number = Date.now) {
    this.nowMs = nowMs;
  }

  next(): string {
    let timestamp = this.nowMs();
    let random: bigint;
    if (timestamp > this.lastTimestamp) {
      random = randomBits74();
    } else {
      timestamp = this.lastTimestamp;
      random = this.lastRandom + 1n;
      if (random > RANDOM_MASK) {
        timestamp += 1;
        random = randomBits74();
      }
    }
    this.lastTimestamp = timestamp;
    this.lastRandom = random;
    return formatUuidV7(timestamp, random);
  }
}
