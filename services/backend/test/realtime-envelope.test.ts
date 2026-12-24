import { describe, expect, it } from "vitest";
import { extractSyncPayload, parseEnvelope } from "../src/realtime/envelope.js";

function varUint(value: number): number[] {
  const bytes: number[] = [];
  let remaining = value;
  do {
    const byte = remaining % 128;
    remaining = Math.floor(remaining / 128);
    bytes.push(byte + (remaining > 0 ? 128 : 0));
  } while (remaining > 0);
  return bytes;
}

function varString(value: string): number[] {
  const encoded = new TextEncoder().encode(value);
  return [...varUint(encoded.byteLength), ...encoded];
}

function syncMessage(syncType: 0 | 1 | 2, payload: Uint8Array): Uint8Array {
  return Uint8Array.from([
    ...varString("board:11111111-1111-4111-8111-111111111111"),
    ...varUint(0),
    ...varUint(syncType),
    ...varUint(payload.byteLength),
    ...payload,
  ]);
}

describe("realtime wire envelope", () => {
  it("parses document routing and sync type", () => {
    const raw = syncMessage(2, Uint8Array.of(1, 2, 3));
    const parsed = parseEnvelope(raw);

    expect(parsed).toEqual({
      documentName: "board:11111111-1111-4111-8111-111111111111",
      messageType: 0,
      syncType: 2,
      byteLength: raw.byteLength,
    });
  });

  it("extracts the exact sync payload without the wire envelope", () => {
    const payload = Uint8Array.from([10, 20, 30, 40]);

    expect(Array.from(extractSyncPayload(syncMessage(1, payload)))).toEqual([10, 20, 30, 40]);
  });

  it("rejects truncated envelopes", () => {
    expect(() => parseEnvelope(Uint8Array.of(0x80))).toThrow(/truncated/i);
  });

  it("rejects non-sync payload extraction", () => {
    const awareness = Uint8Array.from([
      ...varString("board:test"),
      ...varUint(1),
    ]);

    expect(() => extractSyncPayload(awareness)).toThrow(/not a sync message/i);
  });
});
