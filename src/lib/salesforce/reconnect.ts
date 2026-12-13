/** Login hosts for the two standard Salesforce sign-in pages (kept in step with LOGIN_HOSTS in oauth.ts). */
const PRODUCTION = "login.salesforce.com";
const SANDBOX = "test.salesforce.com";

/** Starts the Salesforce sign-in again for an org whose session expired, on the same login host it used before. */
export function reconnectHref(loginHost: string): string {
  if (loginHost === PRODUCTION) return "/api/salesforce/connect?environment=production";
  if (loginHost === SANDBOX) return "/api/salesforce/connect?environment=sandbox";
  return `/api/salesforce/connect?environment=custom&domain=${encodeURIComponent(loginHost)}`;
}

/** A failed scan's message when Salesforce ended our session (SalesforceAuthError's message). */
export const isReconnectError = (message: string | null | undefined) => !!message && /reconnect the org/i.test(message);
