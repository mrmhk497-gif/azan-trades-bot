// Netlify Function for every bot action.
//
// The artifact called actions through the Hatch SDK's RPC (`./actions`).
// Here the same actions live in `../../server/src/actions.ts` and this one
// function dispatches them: the client POSTs `{ action, args }` to
// `/.netlify/functions/actions` and gets the action's result back as JSON.
// Request bodies are validated with the action's own zod schema; unknown
// actions and bad input get a clean 400.
//
// Netlify free functions have a 10-second limit, same as Vercel Hobby —
// the engine's upstream fetches already time out at 8s (see
// server/src/actions.ts), so a slow Yahoo/Coinbase call fails cleanly
// instead of hard-timing-out.

import type { Handler, HandlerEvent } from "@netlify/functions";
import { Actions } from "../../server/src/actions";

type ActionDef = {
  request: { safeParse: (data: unknown) => { success: boolean; data?: unknown } };
  handler: (args: never) => Promise<unknown>;
};

function json(statusCode: number, body: unknown) {
  return {
    statusCode,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  };
}

export const handler: Handler = async (event: HandlerEvent) => {
  if (event.httpMethod !== "POST") {
    return json(405, { ok: false, error: "Sirf POST allowed hai." });
  }
  try {
    const body = (typeof event.body === "string" ? JSON.parse(event.body) : event.body) as {
      action?: unknown;
      args?: unknown;
    } | null;
    const actionName = typeof body?.action === "string" ? body.action : "";
    const def = (Actions as Record<string, ActionDef | undefined>)[actionName];
    if (!def) {
      return json(400, { ok: false, error: "Unknown action." });
    }
    const parsed = def.request.safeParse(body?.args ?? {});
    if (!parsed.success) {
      return json(400, { ok: false, error: "Ghalat input — dobara try karo." });
    }
    const result = await def.handler(parsed.data as never);
    return json(200, result);
  } catch (e) {
    return json(500, {
      ok: false,
      error: e instanceof Error ? e.message : "Server error — dobara try karo.",
    });
  }
};
