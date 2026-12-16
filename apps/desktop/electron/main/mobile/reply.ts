// What a gateway handler hands back to the HTTP server (BE-40): a status and
// a small JSON body. Errors are `{ "error": "<code>" }` with a fixed code and
// never an echo of the request, so a reply cannot carry a secret back.

export interface Reply {
  status: number;
  body: unknown;
}

/** An error reply with a fixed `code`. */
export function fail(status: number, code: string): Reply {
  return { status, body: { error: code } };
}

/** A success reply. */
export function ok(body: unknown): Reply {
  return { status: 200, body };
}
