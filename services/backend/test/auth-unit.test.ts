import { describe, expect, it } from "vitest";
import { hashPassword, verifyPassword } from "../src/auth/password.js";
import { generateOpaqueToken, hashOpaqueToken } from "../src/auth/tokens.js";

describe("auth password and token helpers", () => {
  it("hashes and verifies passwords with per-user salts", async () => {
    const hash1 = await hashPassword("correct horse battery staple");
    const hash2 = await hashPassword("correct horse battery staple");

    expect(hash1).not.toBe(hash2);
    expect(await verifyPassword("correct horse battery staple", hash1)).toBe(true);
    expect(await verifyPassword("wrong password", hash1)).toBe(false);
    expect(await verifyPassword("anything", "invalid-format")).toBe(false);
  });

  it("generates opaque tokens and hashes them deterministically with SHA-256", () => {
    const t1 = generateOpaqueToken();
    const t2 = generateOpaqueToken();
    expect(t1).not.toBe(t2);
    expect(t1.length).toBeGreaterThanOrEqual(32);

    const h1 = hashOpaqueToken(t1);
    const h2 = hashOpaqueToken(t1);
    expect(h1.equals(h2)).toBe(true);
    expect(h1.length).toBe(32);
  });
});
