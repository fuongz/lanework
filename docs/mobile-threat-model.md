# Mobile gateway threat model

What the mobile gateway protects, who might attack it, and what stops them. The
wire details are in the [protocol](protocol.md). The code is
`apps/desktop/electron/main/mobile/`. Where the original plan
(`.agents/research/2026-12-16-mobile-gateway-plan.md`, section 6) and the code
differ, this page follows the code.

## Why it matters

The gateway is the first listener in this app that another machine can reach. An
agent session runs shell commands and writes files with the user's rights. So
the worst outcome is a remote party approving a tool call or sending a prompt:
that is code execution on the Mac.

## Assets

| Asset | Why it matters |
| --- | --- |
| Agent sessions and their transcripts | They run with the user's rights and can name private repos. |
| Permission approvals | One allow-once is a command run on the Mac. |
| Prompts a phone can send | Same reach as an approval. |
| Board content | Read only on the phone, but private. |
| The device registry and the pin | Decide who may connect and which Mac a phone trusts. |
| The TLS private key | Lets a rogue endpoint pose as the Mac. It sits behind Electron `safeStorage`. |

The phone's private key never leaves the phone. The desktop holds public keys and
hashes only.

## Design in one paragraph

Off by default. One self-signed certificate per install, with its key pinned in
the pairing QR. A device is a P-256 key, not a password. Pairing needs a
single-use code, a signature, and a click on the Mac. Reads ride a 60 s ticket.
Anything that changes something, or answers a prompt, carries its own signature
over that exact command. Auth is the device key, never the network position.

## Attackers

| Attacker | Can they reach it? | What they can do | What stops them |
| --- | --- | --- | --- |
| **Rogue LAN client** (no pairing) | Yes, on the bound address, while the gateway is on. LAN is the default interface. | `GET /v1/hello` (version, desktop id, whether pairing is open), or guess a pairing code. Nothing else answers. | 128-bit secret, 15 minute single use code, three bad tries burn it, 5 pair calls a minute per source, one "closed" answer for wrong or expired, the Allow click on the Mac, a hello that names no one. No valid proof means no ticket. |
| **Observed or photographed QR** | Sees the secret and the pin. | Could pair a device if the Mac side allows it. | Single use, 15 minutes, one open code at a time, six-digit SAS and the Allow click, the code is dead after the first request. |
| **Stolen phone, locked** | Holds the device key behind the lock. | Nothing: no unlock, no signature, no ticket. | The app signs with the key only after the user unlocks. Revoke on the Mac. |
| **Stolen phone, unlocked** | Full app access as the device. | Read sessions and the Assistant, send prompts, answer allow-once or deny, read the board. Not: standing rules, modes, files, terminal, board writes. | Revoke, per-device scopes and project list, "Sending requires approval on the Mac", 12 h session cap, audit. See [known limits](#known-limits). |
| **Another node on the tailnet, ACLs open** | Can connect to the bound port. | Same as a rogue LAN client. | Auth is the device key. Restrict the port by Tailscale ACL (below). |
| **Malware on the same Mac** | Can read `app.sqlite`. | Public keys and hashes. The TLS key is wrapped by `safeStorage`. | Same class as every other local secret in the app. No new weakness. |
| **Replay** of a frame or proof | Needs a TLS break first. | A proof inside its 60 s window. | TLS 1.3 with a pin, `jti` memory, `iat` window, single-use tickets bound to a device, a command proof that signs the method, the `clientId` and a hash of the params, idempotent commands. |
| **CSRF or DNS rebinding from a browser** | A page on the LAN can try `fetch` or a WebSocket to the port. | Nothing if the checks hold. | A self-signed certificate (the browser refuses), any `Origin` header is refused on `POST` and upgrade, the `Host` must be the bound address or a certificate name (`421`), `POST` needs `application/json`, no CORS header, and a proof needs a key a page cannot hold. |
| **Log leakage** | Logs, crash reports, screenshots of Settings. | Codes, tickets, proofs, pins. | The ticket rides a subprotocol, not the URL. Gateway log lines are fixed strings. The audit holds metadata only. Errors are fixed sentences. The QR shows only in the Add sheet. |
| **Resource exhaustion** | Unauthenticated floods. | CPU and memory pressure on a machine running agents. | 24 connection cap, 64 KiB requests, absolute 5 s read deadline, per-source limits, backpressure that drops deltas, bounded memory sets. |
| **Confused deputy** | A phone names a session a conductor runs, or a worker's. | Drive a session the user did not mean to. | Answers and sends go through the same checks as the Mac's window, which refuse managed, worker and terminal sessions. |
| **Content as attack surface** | Agent output with links or markdown. | Phishing text. | The wire carries text only. The phone treats it as untrusted. No HTML, no file URLs, no image fetch. |

## Mitigations by area

### Network

- Binds one address, Tailscale (`100.64.0.0/10`, `fd7a:115c:a1e0::/48`) or a
  private IPv4 LAN address. Never `0.0.0.0`, loopback, link-local or public, even
  when named.
- LAN is the default interface. That is a convenience choice: see the next two
  sections.
- Port 47610, then the next ten if it is taken.

### Identity

- The phone pins the certificate key from the QR. A mismatch is a hard stop.
- The device key is P-256, non-exportable on the phone. The desktop stores only
  the public JWK.
- An invalid proof fails. Nothing replaces it.

### Per command

- Reads need the ticket. `sessions.send`, `sessions.stop`, `permission.answer`
  and `device.revoke` need a signature over the method, the `clientId` and the
  params.
- The scope is checked on every call, and the device's revocation is read fresh
  on every call. Project and conversation are checked after.
- A permission answer carries a decision only. The desktop builds the engine's
  answer itself. No tool input, rule, mode or path comes from the phone.

## Kill switch, revoke, self-revoke, expiry

| Control | Who | Effect |
| --- | --- | --- |
| **Kill switch** | The user in Settings, "Disconnect all and turn off" | In one synchronous section: refuse every new request, close every socket with 4403, clear tickets and the open code, close the listener, write an audit row. Paired devices stay, so turning it on again needs no re-pair. |
| **Revoke on the Mac** | The user | Marks the row revoked, deletes its tickets, drops its held prompts, closes its socket with 4403, writes `device_revoked` with no detail. The next ticket mint answers `401 revoked`. |
| **Self-revoke** | The phone, `device.revoke` | Signed, no device id (a phone can only revoke itself). The desktop answers `{}`, then does what Revoke does, and closes with 4403. The audit detail is `{"by":"phone"}`. |
| **Idle expiry** | The desktop | A device unseen for 90 days is revoked as expired. The next ticket mint answers `401 revoked` and the audit row is `device_expired`. The phone pairs again. Checked at start, daily and on every ticket mint. |
| **Session cap** | The desktop | A socket lives 12 h at most, then closes with 4401. The phone signs a new ticket request, so a stolen session cannot live on. |
| **Liveness** | The desktop | A ping every 60 s. Two missed pongs close the socket with 1001. |

Quit and sleep never leave live tickets: they are in memory only.

## Keep awake: the trade-off

A Mac that sleeps cannot answer the phone. An approval waiting on a sleeping Mac
waits until someone wakes it.

| Option | Cost |
| --- | --- |
| Never hold the Mac awake | The phone is unreachable whenever the Mac sleeps. No battery cost, no new exposure. |
| Hold it awake whenever the gateway is on | Always reachable, but a Mac that never sleeps, with an open listener, all day. |
| **Opt-in, only while a socket is open (chosen)** | Reachable while a phone is actively connected. The Mac can still sleep when no phone is. |

What the opt-in adds:

- It is **off by default**. The user turns it on in Settings.
- The blocker (`prevent-app-suspension`) is held only while an authenticated
  socket is open. It is released on the last disconnect, on gateway off, on the
  kill switch and on quit.
- It keeps the app running, not the screen on. The lock screen still locks.
- The cost is power: a connected phone keeps the Mac out of sleep, and so keeps
  the listener and any running agent working. A phone left connected on a charger
  at night does that all night. The 12 h cap and the 60 s ping bound how long a
  forgotten socket stays alive.
- A stolen unlocked phone can also keep the Mac awake. Revoke ends it.

## Tailscale ACL advice

Auth is the device key, not network position, but there is no reason to let every
node on a tailnet reach the port. Restrict it to your own devices.

- Tag or name the Mac and the phone, and allow only the phone to reach the Mac on
  the gateway port (47610 by default, up to 47620 if it was taken).
- Deny that port from every other node, shared users and tagged servers included.
- A tailnet with open ACLs lets any node try pairing codes and call `/v1/hello`.
  They cannot get further without the key, but they can add load and learn when
  pairing is open.

Slice 8 also adds this advice to the Settings help text.

## LAN default: the risk

LAN is the default interface because it works without Tailscale. The price:

- Anyone on that network can reach `/v1/hello` and try `/v1/pair` while the
  gateway is on. Public Wi-Fi, a hotel, a shared office and a guest network are
  the bad cases.
- The pin protects the phone from a rogue Mac. It does not hide the listener.
- A pairing code lives at most 15 minutes, and pairing still needs the Allow
  click, so the window is short and a stranger alone cannot use it.

Advice: turn the gateway on at home or on Tailscale, and off (or use the kill
switch) on a network you do not trust. Prefer the Tailscale interface when one is
available.

## The interface watcher

The desktop polls the saved interface every 10 s and on resume or unlock. If it
disappears or changes address, the listener closes, open sockets close with 1001,
and Settings shows `no-interface` or `interface-missing`. It binds again when the
interface returns. The pin is unchanged. This avoids a gateway silently moving to
another address on another network.

## Audit

Metadata only: kind, device, project, conversation, and a short fixed detail such
as a tool name, a decision or a request id. Never prompt text, tool input,
pairing codes, tickets, proofs or keys. A detail that is not a flat object of
short scalars is stored as `{"dropped":true}`, so a careless caller cannot
write content into it. The device's name is copied into each of its rows,
so a row reads after the phone is revoked. Kept 90 days or 5 000 rows, whichever is
smaller. Settings reads the newest 200. A failed write never stops the gateway or
the kill switch.

## Known limits

These are accepted, and documented here so no one assumes otherwise.

- **A stolen unlocked phone.** It can read, send prompts and answer allow-once or
  deny until the user revokes it. Sending a prompt to an agent that already has
  Allow rules in place is the real exposure. Mitigations are partial: turn on
  "Sending requires approval on the Mac" for that device, give it fewer scopes
  and projects, revoke fast, check the audit.
- **Dedupe works only if the phone reuses its Secure Enclave key.** A re-pair
  with the same key replaces its row in place. A reinstall that makes a new key
  is a new device and takes a new slot. The old row stays until it is revoked or
  it expires after 90 days.
- **The cap refuses a new code at 5 devices.** Opening a code is refused at the
  cap even when the phone is a re-pair of a listed one. The user revokes a row
  first. The plan said 8.
- **LAN is open to the whole network.** See above.
- **A photographed QR plus a user who clicks Allow blindly.** The six-digit SAS
  only helps if the user compares it. If the SAS is switched off, the Allow
  click is the only gate.
- **A denied or timed out held prompt sends the phone no signal.** It learns from
  the transcript.
- **No push and no relay yet.** A phone must reach the Mac directly.
- **Malware on the Mac** is out of scope: it has the same reach as the user.

## Differences from the plan

| Plan | Code |
| --- | --- |
| 8 devices | 5 |
| 5 wrong tries burn the code | 3 |
| 10 pair calls a minute per source | 5 |
| 4-digit SAS | 6 digits |
| Ticket redeem failures: 5 minute block | 429 after 10 failed redeems in a minute |
| Per device send 6 a minute | 30 a minute for send and stop, 60 for answers |
| A re-pair is a new device | The same key replaces its row in place (BE-45) |
| Self-revoke not planned | `device.revoke`, signed, closes with 4403 |
