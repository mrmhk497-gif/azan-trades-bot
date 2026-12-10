// Typed RPC client for the Netlify deployment.
//
// Same method names as the artifact's client (`api.getSignal(...)` etc.),
// so `App.tsx` is unchanged. Instead of the Hatch SDK, every call POSTs
// `{ action, args }` to the single Netlify Function
// `/.netlify/functions/actions`.
// Types come from the server actions file — no codegen.

import type { Actions } from "../../server/src/actions";

type HandlerResult<A extends keyof typeof Actions> = Awaited<
  ReturnType<(typeof Actions)[A]["handler"]>
>;

async function callAction<A extends keyof typeof Actions>(
  action: A,
  args: unknown,
): Promise<HandlerResult<A>> {
  const res = await fetch("/.netlify/functions/actions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ action, args }),
  });
  if (!res.ok) {
    throw new Error(`Server se jawab nahi mila (HTTP ${res.status}). Dobara try karo.`);
  }
  return (await res.json()) as HandlerResult<A>;
}

export const api = {
  trackVisit: (args: { deviceId: string }) => callAction("trackVisit", args),
  adminStats: (args: { adminKey: string }) => callAction("adminStats", args),
  verifyKey: (args: { key: string; deviceId: string }) => callAction("verifyKey", args),
  adminListKeys: (args: { adminKey: string }) => callAction("adminListKeys", args),
  adminCreateKey: (args: { adminKey: string; label: string; isDemo?: boolean; expiresInMinutes?: number }) =>
    callAction("adminCreateKey", args),
  adminRevokeKey: (args: { adminKey: string; id: number; revoked: boolean }) =>
    callAction("adminRevokeKey", args),
  adminResetDevice: (args: { adminKey: string; id: number }) =>
    callAction("adminResetDevice", args),
  getSignal: (args: { symbol: string; interval: "1m" | "5m"; key: string; deviceId: string }) =>
    callAction("getSignal", args),
  scanPair: (args: { symbol: string; interval: "1m" | "5m"; key: string; deviceId: string }) =>
    callAction("scanPair", args),
};

// Same helper type the artifact's client exported, so App.tsx's
// `ApiResponse<typeof api, "getSignal">` annotations keep working.
export type ApiResponse<T, K extends keyof T> =
  T[K] extends (args: never) => Promise<infer R> ? R : never;
