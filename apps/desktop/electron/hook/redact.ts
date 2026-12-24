// What the checkpoint hook strips from text before it leaves the machine: a
// summary, a request, a command line, a log line (FE-78/D3). It also decides
// whether a WIP snapshot may be pushed: an added line it would change keeps
// the snapshot home.
//
// NOTE: It is greedy. A false positive costs a word in a summary, a false
// negative puts a key on a server. It still leaves ordinary flags alone:
// `mkdir -p x`, `git log -p` and `ssh -p 2222 h` are not passwords.

import { buildSecretRules, stripPrivate } from "@lanework/contracts";

const RULES = buildSecretRules({
  secret: "[REDACTED]",
  key: "[REDACTED]",
  jwt: "[REDACTED jwt]",
  pemPrefix: "[REDACTED $1]",
});

/**
 * Strip `<private>` blocks first, then anything that looks like a credential.
 * Every caller (the hook's request, reply and commands, and the app's own
 * stores and wire text) goes through here, so a private block leaves nowhere.
 *
 * NOTE: It is greedy. A false positive costs a word in a summary, a false
 * negative puts a key on a server.
 */
export function redact(input: string): string {
  return redactSecrets(stripPrivate(input, "[private]"));
}

/**
 * The credential rules alone, without `<private>`. The WIP check asks it
 * whether an added line looks like a secret: a line of code that mentions
 * `<private>` is not one, and must not keep the snapshot home.
 */
export function redactSecrets(input: string): string {
  let out = input;
  for (const [pattern, replacement] of RULES)
    out = out.replace(pattern, replacement);
  return out;
}
