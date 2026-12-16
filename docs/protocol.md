# Mobile gateway protocol

The wire protocol the Lanework desktop serves to a paired phone. It is written
for the phone team and for future relay work. The desktop code is
`apps/desktop/electron/main/mobile/`. The frames, shapes and fixtures are in
[`@lanework/contracts`](https://github.com/lanework-dev/contracts) 0.10.0
(`src/mobile/`). When this page and the code disagree, the code wins. For the
risks behind each rule, read the [threat model](mobile-threat-model.md).

## At a glance

- The gateway is **off by default**. The user turns it on in Settings, Mobile.
- It is one HTTPS server with a self-signed P-256 certificate, TLS 1.3 only.
  The phone pins the certificate's key (SPKI hash) from the pairing QR.
- It binds one address: a Tailscale address or a private LAN address. LAN is
  the default interface. It never binds a wildcard, loopback or public address.
- The port starts at `DEFAULT_MOBILE_PORT` (47610). If it is taken, the next
  ten are tried. The QR and the `endpoint_changed` event carry the real port.
- A device is a P-256 key made on the phone. The desktop stores the public key
  only. There is no shared secret after pairing.
- Everything after pairing rides one WebSocket of JSON text frames.

## Endpoints

| Route | Auth | Purpose |
| --- | --- | --- |
| `GET /v1/hello` | none, 30 per minute per source address | `PublicHello`: protocol version, capabilities, desktop id, whether pairing is open, and a one-use `nonce` (60 s). No names, no counts. |
| `POST /v1/pair` | pairing secret and a signature | Redeem the open code with the phone's public key. Answers only after the user clicks Allow on the Mac. |
| `POST /v1/ticket` | `Authorization: Lanework-Proof <JWS>` | Mint a 60 s single-use socket ticket. The body is empty. |
| `GET /v1/socket` | ticket | WebSocket upgrade with subprotocols `lw.v1` and `ticket.<t>`. |

Rules for every route:

- Any other path or method answers a fixed `404 {"error":"not_found"}`.
- The `Host` header must be the bound address or a name in the certificate,
  with the port. Otherwise `421`. This stops DNS rebinding.
- A request with an `Origin` header is refused with `403` on `POST` routes and
  on the upgrade. Browsers always send one, the phone's native client never
  does. No CORS header is ever sent.
- `POST /v1/pair` needs `Content-Type: application/json`. A body over 64 KiB
  answers `413`. Headers and body have an absolute 5 s read deadline.
- At most 24 connections at once before authentication.
- Error bodies are `{"error":"<code>"}`: a fixed code, never an echo.
- While the gateway is shutting down every route answers `503`.

### The ticket rides a subprotocol

The phone offers `Sec-WebSocket-Protocol: lw.v1, ticket.<ticket>`. The ticket
is never in the URL, so it is in no access log. The desktop echoes only `lw.v1`.
The header must hold exactly one `lw.v1` and exactly one `ticket.` item, and be
at most 256 bytes.

Upgrade refusals are plain HTTP: `401` (no, bad, used or expired ticket, or a
revoked device), `403` (`Origin`), `404` (path), `421` (`Host`), `429` (ten
failed redeems from one source in a minute), `503` (gateway off).

## Pairing

### The QR link

```text
lanework://pair?v=1&id=<codeId>&h=<host>&p=<port>&n=<name>#c=<secret>&k=<pin>&d=<desktopId>
```

| Field | Meaning |
| --- | --- |
| `v` | Link version, 1. |
| `id` | The code's public id, 22 characters. |
| `h`, `p` | Address and port to try. `h` is an IP literal (no brackets) or a name. |
| `n` | A host name (MagicDNS), only when known. Try it first, then `h`. |
| `c` | The secret: 128 bits, base32, 26 characters, upper case. |
| `k` | The SPKI pin: base64url SHA-256 of the certificate's public key, 43 characters. |
| `d` | The desktop id, 22 characters. |

`c`, `k` and `d` sit in the URL **fragment**, so no request line, proxy or log
ever carries them. The phone stores `k` and `d` and aborts on any TLS pin
mismatch.

### Steps

1. In Settings the user opens a code. It lives 15 minutes and works once. Only
   one code is open at a time: opening another closes the old one. The desktop
   keeps a salted hash of the secret, in memory.
2. The phone scans the QR and makes a P-256 key (Secure Enclave on iOS).
3. It connects over TLS and checks the SPKI hash against `k`.
4. It calls `GET /v1/hello` for the `nonce`.
5. It sends `POST /v1/pair` with `PairRequest`: `clientId`, `codeId`, `secret`,
   `deviceName` (at most 60 characters, shown as untrusted text), the public
   key (JWK), `nonce`, and `signature`.
6. The signature is ES256 (JOSE r then s, base64url) over 132 bytes:
   `"lw-pair-v1"`, the 26 secret characters, the 32 nonce bytes, then the key's
   `x` and `y` (32 bytes each). It proves the phone holds the key.
7. The desktop checks the secret, the nonce, the signature and the room for a
   device. It then burns the code and **holds the request**.
8. If the user asked for the short authentication string (the default), the Mac
   shows a six-digit SAS and an Allow button. The phone shows the same digits
   and the user compares them. The SAS is the first 4 bytes of
   `SHA-256("lw-sas-v1" || secret || x || y || pin)` as an unsigned big-endian
   number, mod 10^6, zero padded, shown as `123 456`. Layouts and test vectors
   are in the contracts (`pairing.ts`, `fixtures/mobile/vectors/auth-v1.json`).
9. On Allow the desktop saves the device with all five scopes and the projects
   the user ticked (none by default), and answers `PairResult`. On Deny, a 120 s
   timeout or a hang-up it saves nothing. The code is dead either way.

A retry with the same `clientId`, secret and key after a dropped answer gets the
same `PairResult` for 10 minutes. It does not make a second device.

### Pairing answers

| Status | Body | Meaning |
| --- | --- | --- |
| 200 | `PairResult` | Paired. |
| 400 | `invalid` | Body is not a `PairRequest`. |
| 401 | `pairing_failed` | Wrong secret, nonce or signature. Three of these burn the open code. |
| 403 | `pair_denied` | The user pressed Deny. |
| 404 | `pairing_closed` | No open code, wrong `codeId`, expired or already used. One answer for all, so there is no oracle. |
| 408 | `pair_timeout` | Nobody answered on the Mac in 120 s. |
| 409 | `device_limit` | All device slots are taken (see below). |
| 429 | `rate_limited` | More than 5 calls a minute from one source address. |

### The 5-device cap and re-pair

At most **5** devices are paired (`MOBILE_LIMITS.devices`). The plan said 8; the
code uses 5.

- At 5 devices, **opening a code is refused** in Settings (`device-limit`), even
  if the phone that wants to pair is one that is already on the list. The user
  must revoke a row first. Settings tells the user this.
- `POST /v1/pair` with a code that is already open answers `409 device_limit`
  only if the key is new and no slot is free.
- **Re-pair with the same key replaces the row in place (BE-45).** A phone that
  unpaired itself while the Mac was away, or that was reinstalled with the same
  Secure Enclave key, gets its old row back: same device id, same name, same
  projects unless this pairing picked some. It takes no new slot. The SAS and
  Allow are never skipped. Its old tickets are deleted and a socket still open
  closes with 4409. The audit row `pair_allowed` has `"replaced":true`.
- A phone that makes a new key is a new device. It is deduplicated only when it
  reuses the key.

## Tickets and proofs

A proof is a compact JWS: `base64url(header).base64url(payload).base64url(sig)`,
signed with ES256 (r then s, never DER). The signing input is the first two parts
as they arrived. Proofs hold a path, never a host or port, so a relay can forward
them unchanged.

### Ticket proof

`POST /v1/ticket` carries `Authorization: Lanework-Proof <JWS>`.

- Header: `{"alg":"ES256","typ":"lw-ticket+jwt","kid":"<deviceId>"}`.
- Payload: `htm` `"POST"`, `htu` `"/v1/ticket"`, `iat` (epoch seconds), `jti`
  (random 128 bits), `did`, `jkt` (RFC 7638 thumbprint of the device key).
- `iat` must be within 60 s of the desktop clock. A `jti` is remembered 5
  minutes.

The desktop checks in this order, so nothing about a device leaks to someone who
cannot sign for it: shape, the device exists, the signature, `kid` and `did`,
`jkt`, `iat`, **then** revoked, the per-device limit and last the `jti`. An
invalid proof fails. It never falls back to anything else.

| Status | Body | Meaning |
| --- | --- | --- |
| 200 | `TicketResult` | `ticket` (43 characters), `ttl` 60, `expiresAt`. |
| 401 | `unauthorized` | No, bad, stale or replayed proof, or an unknown device. |
| 401 | `revoked` | The device was revoked or expired. Pair again. |
| 429 | `rate_limited` | 20 mints a minute per source, 12 a minute per device. |

A ticket is 32 random bytes, held in memory only, bound to the device, spent at
the upgrade. A restart invalidates all tickets.

### Command proof

The socket itself carries no bearer: the ticket named the device at upgrade.
Reads lean on that. A command that changes something or answers a prompt also
carries a `proof` member in its request frame.

| Signed method | Why |
| --- | --- |
| `sessions.send` | Sends a prompt to an agent. |
| `sessions.stop` | Stops a turn. |
| `permission.answer` | Approves or denies a tool call. |
| `device.revoke` | Unpairs the device. |

The header `typ` is `lw-command+jwt`. The payload has `htm` `"WS"`, `htu`
`"/v1/socket"`, `iat`, `jti`, `did`, `jkt`, plus `method` (the frame's method),
`cid` (the params' `clientId`) and `ph` (base64url SHA-256 of the params as
canonical JSON, RFC 8785). One proof signs one command: it cannot be borrowed by
another. The same proof twice is a replayed `jti`. A retry is a **new frame with
its own proof** and the same `clientId`.

Any proof fault, including a missing proof, answers `unauthorized`, closes the
socket with **4401**, and writes one audit row. The phone mints a new ticket and
signs again.

## Frames

JSON text, one message per frame, UTF-8, no binary. A frame carries no version:
`hello` agrees one.

```text
phone → desktop   { "type": "request",  "id": "<id>", "method": "<name>", "params": { "clientId": "<uuid>", ... }, "proof": "<JWS>"? }
desktop → phone   { "type": "response", "id": "<same>", "ok": true,  "result": { ... } }
                  { "type": "response", "id": "<same>", "ok": false, "error": { "code", "message", "retryable" } }
desktop → phone   { "type": "event", "event": "<name>", "sub": "<id>"?, "seq": 12?, "data": { ... } }
```

- The first request on a socket must be `hello` (or `ping`). Anything else
  answers `invalid` "Say hello first."
- `hello` params: `clientId`, `client` (`app`, `build`, `platform`), `protocol`
  (the highest the phone speaks), `capabilities`. The result holds `protocol`
  (the lower of the two), `epoch`, `serverTime`, `desktop`, `capabilities`,
  `device`, and the live `limits`.
- A phone shows a feature only if its capability is in
  `HelloResult.capabilities`. It never requires version parity.
- The desktop checks every request against the strict shapes: unknown fields,
  over-long strings and wrong enums answer `invalid`. A phone's decoder of
  desktop frames should ignore fields it does not know.
- An unknown method answers `unsupported_method`, a missing capability
  `unsupported_capability`, and an unknown event name is ignored. None of them
  closes the socket.
- A frame that is binary closes the socket with 1003, one that is not valid
  JSON or not a request with 1008, one over 64 KiB with 1009.
- A request id is 1 to 64 characters of `A-Za-z0-9_-`.

### Dispatch order

Every call is checked in this order. A refusal says the same thing whether the
thing exists or not.

1. The device is still paired. `revoked_at` is read fresh on every call.
   Otherwise `revoked`, and the socket closes with 4403.
2. The method is known (`unsupported_method`), `hello` came first, the
   capability is offered (`unsupported_capability`), and the device holds the
   scope (`forbidden_scope`).
3. The params fit the contract shape (`invalid`).
4. A signed method has a good proof (`unauthorized`, close 4401).
5. The project is shared with the device and the conversation is in it, else
   `gone`. A missing project and an unshared one look the same.
6. A conductor's, a worker's or a terminal's session refuses with `managed`,
   `worker` or `terminal`.

### Idempotency

Every command's params hold `clientId`, a UUID made once per command. The
desktop remembers the answer for 10 minutes per device and replays it on a
retry. The same `clientId` with different params is `invalid`. Only an answer is
kept: a refusal is forgotten so a retry can succeed.

## Methods

Scope is the device scope the call needs. Capability is what the desktop must
have named in `hello`. Proof says the frame must carry a command proof.

| Method | Scope | Capability | Proof | Result |
| --- | --- | --- | --- | --- |
| `hello` | none | `core` | no | `HelloResult` |
| `ping` | none | `core` | no | `{ serverTime }` |
| `projects.list` | `sessions:read` | `sessions.read` | no | `{ projects }` |
| `sessions.list` | `sessions:read` | `sessions.read` | no | `{ items, nextCursor }` |
| `sessions.subscribe` | `sessions:read` | `sessions.read` | no | `{ subscription, epoch, seq }` with `events` or a `snapshot` |
| `sessions.unsubscribe` | `sessions:read` | `sessions.read` | no | `{}` |
| `sessions.earlier` | `sessions:read` | `sessions.read` | no | `{ turns, earlier }` |
| `sessions.send` | `sessions:write` | `sessions.send` | **yes** | `{ engine, held }` |
| `sessions.stop` | `sessions:write` | `sessions.stop` | **yes** | `{}` |
| `permission.answer` | `permissions:answer` | `permissions.answer` | **yes** | `{}` |
| `needs.list` | `sessions:read` | `needs` | no | `{ items }` |
| `assistant.open` | `assistant:chat` | `assistant` | no | `{ conversation }` |
| `board.view` | `board:read` | `board.read` | no | `BoardView` |
| `board.card` | `board:read` | `board.read` | no | `CardDetailView` |
| `device.revoke` | none | `device.revoke` | **yes** | `{}` |

Scopes are `sessions:read`, `sessions:write`, `permissions:answer`,
`assistant:chat` and `board:read`. Pairing grants all five. Which projects a
device sees is a separate list, empty until the user ticks some.

Notes:

- `sessions.send` text is 1 to 16 000 characters. If the device's "Sending
  requires approval on the Mac" switch is on, the prompt is **held** in memory
  for 120 s (at most 5 per device, 20 in all) and the result says `held: true`.
  Allow on the Mac sends it. Deny or a timeout sends the phone no signal: it
  learns from the transcript. Text that is already a Lanework envelope is
  refused as `invalid`.
- `permission.answer` carries a decision (allow once or deny) and, for a question
  card, its answers. No mode, rule, tool input, path or "always allow" is
  accepted.
- `assistant.open` only names the project's Assistant conversation. A phone never
  creates it: if it was never opened on the Mac the answer is `gone`. Chat then
  uses `sessions.*` by that id.
- The board is read only. There is no lane move, tick, edit or comment.
- `sessions.earlier` takes `limit` 1 to 50. A board page holds at most 50 cards.

### `device.revoke`

A phone unpairs itself. It is best effort: the Mac may be away, and the Mac's
Settings can still revoke the row.

- `params` is `{ clientId }` only. **There is no device id.** The desktop
  revokes the socket's own device and no other, so a phone cannot name another.
- The frame is signed. It needs no scope.
- The desktop answers `{}` **first**. Then it drops the device's held sends,
  marks the row revoked, deletes its tickets, and closes that socket with **4403**
  (`revoked`). The phone forgets the pairing and does not retry.
- Audit: one `device_revoked` row with detail `{"by":"phone"}`. The Mac's Revoke
  writes the same row with **no detail**.

## Events

| Event | Capability | `sub` and `seq` | `data` |
| --- | --- | --- | --- |
| `transcript` | `sessions.read` | yes | One of `{kind:"turn",turn}`, `{kind:"delta",text}`, `{kind:"state",engine}`, `{kind:"moved"}`. |
| `permission` | `needs` | no | `{ card }`: a card appeared. |
| `permission_done` | `needs` | no | `{ project, conversation, requestId }`: answered here or on the Mac. |
| `needs` | `needs` | no | `{ count }`: how many things wait on the user. |
| `endpoint_changed` | `core` | no | `{ port }`: the port moved, the host did not. Reconnect there. |
| `closing` | `core` | no | `{ reason }`: the socket is about to close. |

Cursor rules:

- `seq` is per conversation and starts again when the app starts. `epoch` is a
  random id made per app run. A phone that sees a new `epoch` drops every cursor
  and takes a snapshot.
- `sessions.subscribe` with `after` answers the missed `events` and a null
  `snapshot`, or, when the desktop no longer holds them, null `events` and a
  `snapshot` (the tail of the thread, at most 200 turns of 32 KiB each).
- Deltas go in batches, at most one flush per subscription every 100 ms.
- If a socket has more than 1 MiB queued, the desktop drops `delta` events for
  it and sends one `moved`. The phone refetches. Nothing queues without bound.
- A hidden conversation gets only status events. Subscribing from the phone
  does not change what the Mac's windows receive.

## Close codes

The close code always arrives. The `closing` event may not, when the link drops.
A phone acts on the code and reads the reason when it has one.

| Code | Reasons | The phone should |
| --- | --- | --- |
| 1001 | `shutdown`, `restart`, `address_changed`, a missed ping | Reconnect with backoff. |
| 4401 | `reauth` (12 h session ended, or a bad proof) | Mint a new ticket and reconnect at once. |
| 4403 | `revoked`, `kill_switch` | Not retry. One `POST /v1/ticket` tells them apart: `revoked` means pair again, no answer means the gateway is off. |
| 4409 | `replaced` | Stay quiet. A newer socket of the same device (or a re-pair) took over. |
| 1003, 1008, 1009 | Binary frame, invalid frame, frame over 64 KiB | Fix the client. |

One socket per device. A second connection replaces the first with 4409.

## Errors

The message is a fixed sentence of at most 200 characters, never an engine's
error (it may carry a path).

| Code | Retryable | Meaning |
| --- | --- | --- |
| `unauthorized` | no | No valid proof, ticket or session. |
| `forbidden_scope` | no | The device lacks the method's scope. |
| `rate_limited` | yes | Slow down. |
| `gone` | no | The card, session or project does not exist or is not shared. |
| `managed` | no | A conductor runs the session. |
| `worker` | no | A card's worker session: not sendable from the phone. |
| `terminal` | no | A terminal runs the session. |
| `not_ready` | yes | The desktop is starting or the thing is not open yet. |
| `invalid` | no | Malformed request or a broken limit. |
| `unsupported_capability` | no | The desktop lacks the capability. |
| `unsupported_method` | no | The desktop does not know the method. |
| `revoked` | no | The device was revoked on the Mac. Forget the pairing. |
| `too_large` | no | The answer is over a cap. |
| `internal` | yes | The desktop failed; nothing more is said. |

## Limits

| What | Limit |
| --- | --- |
| Request frame (phone to desktop) | 64 KiB |
| Frame (desktop to phone) | 1 MiB, snapshots are paged below it |
| Subscriptions per socket | 8 |
| Snapshot | 200 turns, 32 768 characters of text per turn |
| Board page | 50 cards |
| Paired devices | 5 |
| Unauthenticated connections | 24 |
| Requests running at once per socket | 16 |
| Calls per socket | 600 a minute |
| `sessions.send`, `sessions.stop` per device | 30 a minute each |
| `permission.answer` per device | 60 a minute |
| `GET /v1/hello` per source | 30 a minute |
| `POST /v1/pair` per source | 5 a minute |
| `POST /v1/ticket` | 20 a minute per source, 12 a minute per device |
| Failed ticket redeems per source | 10 a minute, then `429` |
| Ticket life | 60 s, single use |
| Proof clock skew | 60 s |
| Remembered `clientId`, `jti` | 10 minutes, 5 minutes |
| Pairing code | 15 minutes, 3 bad tries burn it |
| Pairing request waits for Allow | 120 s |
| Held prompt waits for Allow | 120 s |

`HelloResult.limits` reports the live frame, subscription, snapshot and board
caps. Read them there rather than hard coding them.

## Gateway lifecycle (slice 8)

These were added in BE-43. They change nothing on the wire except where a close
code or an error appears below.

### Keep awake

Settings has an opt-in switch, "Keep this Mac awake while a phone is connected".
It is **off by default**. When on, the desktop holds Electron's
`powerSaveBlocker.start("prevent-app-suspension")` only while at least one
authenticated socket is open. It releases the blocker on the last disconnect,
when the gateway is turned off, on the kill switch and on quit. With the switch
off, a sleeping Mac drops the sockets and the phone reconnects after wake.

### Liveness and session life

- The desktop pings each socket every 60 s. Two pings without a pong close the
  socket with **1001**.
- A socket lives at most 12 h. Then it closes with **4401** (`reauth`) and the
  phone mints a new ticket, which costs one signature.

### Idle expiry

A device not seen for **90 days** (`last_seen_at`, or `created_at` if it never
connected) is revoked as expired. The next `POST /v1/ticket` answers `401
revoked`, and the audit row is `device_expired`. The phone must pair again. The
check runs when the gateway starts, once a day while it is on, and on every
ticket mint and socket upgrade. Like a revoke, it also deletes the device's
tickets and closes its socket with **4403**.

### Interface watcher

The desktop checks the saved interface every 10 s and on system resume or
unlock. If the interface disappears or its address changes:

- the listener closes and open sockets close with **1001** `address changed`;
- Settings shows `no-interface` or `interface-missing`;
- the gateway binds again when the interface returns.

The certificate and the pin do not change, so no phone has to pair again. The
phone reconnects to the host it already knows, and to the new port if the
`endpoint_changed` event or a failed connect says it moved.

### Audit

`mobile_audit` rows hold metadata only: the kind, the device, the project, the
conversation, and a short fixed detail such as a tool name, a decision or a
request id. They never hold prompt text, tool input, pairing codes, tickets,
proofs or keys. The desktop enforces this on every row: a detail must be a flat
JSON object of at most 8 short scalars (strings up to 80 characters), or it is
stored as `{"dropped":true}`. Rows are kept 90 days or 5 000 rows, whichever is
smaller, and pruned when the gateway starts, once a day and at quit. Settings
reads the newest 200. Slice 8 adds the kinds `device_expired` (detail
`{"idleDays":n}`) and `keep_awake` (detail `{"on":true|false}`).

A row with a device carries its name as `device` in the detail, copied when
the row is written, so Activity still names a phone after it is revoked or
re-paired (it is left out only when the detail already has 8 fields).

The `result` field of these kinds is one of a fixed list:

| Kind | `result` |
| --- | --- |
| `session_send` | `sent` (delivered), `held` (waits for the Mac), or an error code |
| `session_stop` | `stopped`, or an error code |
| `held_send_outcome` | `allowed`, `denied`, `expired`, `dropped`, `failed` |

An error code is one of the protocol's `ERROR_CODES` (`invalid`, `gone`,
`rate_limited` and so on); a send refused because its text is already an
envelope adds `"reason":"envelope"`. When the engine itself fails, a send,
a stop and a permission answer still write their one row, with `internal` as
the result; no other method logs an internal fault.

## Never on the wire

- A permission answer's mode, rule, tool input, path, folder, "always allow" or
  "allow for the session".
- Tool input or output (a tool row is `{ tool, summary }`), an engine's error
  message, terminal ids or output, files, diffs, git operations, the file tree,
  `~/.claude*`, Lanework or cloud credentials, MCP tool lists, memory files, the
  permission rules store, `lanework-kit` search, image bytes.
- The pairing secret outside the URL fragment and the pairing request. A private
  key at all. An address or host in a signed field.
- Board writes, including a lane move.

Adding any of these is a new scope and a new capability, never a widening of an
existing one.

## For a relay

Nothing in the protocol assumes a direct connection. Addresses appear only in the
pairing link. A relay forwards `/v1/ticket`, the pairing calls and the socket's
bytes without changing a frame or a signed field. The desktop still checks the
device key itself, so a relay is not trusted.
