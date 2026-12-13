import { describe, expect, it } from "vitest";
import { LOGIN_HOSTS, resolveLoginHost } from "./oauth";
import { isReconnectError, reconnectHref } from "./reconnect";
import { SalesforceAuthError } from "./client";

describe("reconnectHref", () => {
  it("signs in again on the host the org used", () => {
    for (const host of [LOGIN_HOSTS.production, LOGIN_HOSTS.sandbox, "flyer-club.my.salesforce.com"]) {
      const params = new URL(reconnectHref(host), "https://x").searchParams;
      expect(resolveLoginHost(params.get("environment"), params.get("domain"))).toBe(host);
    }
  });
  it("recognises an expired session", () => {
    expect(isReconnectError(new SalesforceAuthError().message)).toBe(true);
    expect(isReconnectError("Query timed out")).toBe(false);
  });
});
