import { describe, expect, it } from "vitest";

import { isBlockedIp } from "./connector/cimd";
import { isPublicAddress } from "./posting-fetch";

// One list behind both callers, so they can't disagree again.
describe("isPublicAddress and isBlockedIp", () => {
  it("refuse every reserved range, in IPv4 and inside IPv6", () => {
    for (const address of [
      "::127.0.0.1",
      "::10.0.0.1",
      "::2",
      "2002:7f00:1::",
      "2002:c0a8:101::1",
      "64:ff9b::808:808",
      "64:ff9b:1::7f00:1",
      "fec0::1",
      "192.88.99.1",
      "::ffff:c058:6301",
      "2001::1",
      "2001:2::1",
      "3fff::1",
      "3fff:fff::1",
      "5f00::1",
      "::ffff:7f00:1",
      "::ffff:192.168.0.1",
      "fe80::1%eth0",
      "not an ip",
    ]) {
      expect(isPublicAddress(address), address).toBe(false);
      expect(isBlockedIp(address), address).toBe(true);
    }
  });

  it("allow real public addresses", () => {
    for (const address of ["8.8.8.8", "93.184.216.34", "2606:4700::1111", "2001:4860:4860::8888", "3fff:1000::1", "::ffff:8.8.8.8", "::ffff:808:808", "2002:808:808::1"]) {
      expect(isPublicAddress(address), address).toBe(true);
      expect(isBlockedIp(address), address).toBe(false);
    }
  });
});
