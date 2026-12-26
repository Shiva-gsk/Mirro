import { afterEach, describe, expect, it, vi } from "vitest";
import { getWsUrl } from "../src/api.js";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("getWsUrl", () => {
  it("uses the configured VITE_REALTIME_URL", () => {
    vi.stubEnv("VITE_REALTIME_URL", "wss://mirro.fly.dev/realtime");
    expect(getWsUrl()).toBe("wss://mirro.fly.dev/realtime");
  });

  it("does not derive the realtime URL from the page host", () => {
    vi.stubEnv("VITE_REALTIME_URL", "");
    expect(getWsUrl()).toBe("");
  });
});
