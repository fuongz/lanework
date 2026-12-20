// What the checkpoint hook strips from text before it leaves the machine: a
// summary, a request, a command line, a log line (FE-78/D3). It also decides
// whether a WIP snapshot may be pushed: an added line it would change keeps
// the snapshot home.
//
// NOTE: It is greedy. A false positive costs a word in a summary, a false
// negative puts a key on a server. It still leaves ordinary flags alone:
// `mkdir -p x`, `git log -p` and `ssh -p 2222 h` are not passwords.

import { buildSecretRules } from "../../shared/redact-patterns";

const RULES = buildSecretRules({
  secret: "[REDACTED]",
  key: "[REDACTED]",
  jwt: "[REDACTED jwt]",
  pemPrefix: "[REDACTED $1]",
});

/**
 * Strip anything that looks like a credential.
 *
 * NOTE: It is greedy. A false positive costs a word in a summary, a false
 * negative puts a key on a server.
 */
export function redact(input: string): string {
  let out = input;
  for (const [pattern, replacement] of RULES)
    out = out.replace(pattern, replacement);
  return out;
}
