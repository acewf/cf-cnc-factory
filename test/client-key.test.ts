import { describe, expect, it } from "vitest";
import { clientKey, coarseKey } from "../src/client-key";

describe("clientKey", () => {
  it("keeps an IPv4 address whole", () => {
    expect(clientKey("203.0.113.9")).toBe("203.0.113.9");
  });
  it("groups IPv6 by its /64, however it is written", () => {
    const k = "v6:2001:0db8:0001:0002";
    expect(clientKey("2001:db8:1:2::1")).toBe(k);
    expect(clientKey("2001:0db8:0001:0002:dead:beef:cafe:0001")).toBe(k);
    expect(clientKey("2001:DB8:1:2:ffff:ffff:ffff:ffff")).toBe(k);
    expect(clientKey("2001:db8:1:3::1")).not.toBe(k);
  });
  it("expands :: at the start, middle and end", () => {
    expect(clientKey("::1")).toBe("v6:0000:0000:0000:0000");
    expect(clientKey("2001:db8::")).toBe("v6:2001:0db8:0000:0000");
    expect(clientKey("fe80::1%eth0")).toBe("v6:fe80:0000:0000:0000");
  });
  it("reads an IPv4-mapped address as the IPv4 address", () => {
    expect(clientKey("::ffff:203.0.113.9")).toBe("203.0.113.9");
    expect(clientKey("64:ff9b::192.0.2.1")).toMatch(/^v6:0064:ff9b/);
  });
  it("answers unknown for anything else", () => {
    for (const bad of [
      null,
      undefined,
      "",
      "nope",
      "1.2.3",
      "999.1.1.1",
      "1:2:3",
      "1::2::3",
      "g::1",
      "1:2:3:4:5:6:7:8:9",
    ]) {
      expect(clientKey(bad as string)).toBe("unknown");
    }
  });
});

describe("coarseKey", () => {
  it("widens an IPv6 /64 to its /48 and leaves IPv4 alone", () => {
    expect(coarseKey(clientKey("2001:db8:1:2::1"))).toBe(
      coarseKey(clientKey("2001:db8:1:ffff::9")),
    );
    expect(coarseKey(clientKey("2001:db8:1:2::1"))).toBe(
      "v6/48:2001:0db8:0001",
    );
    expect(coarseKey(clientKey("2001:db8:2:2::1"))).not.toBe(
      coarseKey(clientKey("2001:db8:1:2::1")),
    );
    expect(coarseKey("203.0.113.9")).toBe("203.0.113.9");
    expect(coarseKey("unknown")).toBe("unknown");
  });
});
