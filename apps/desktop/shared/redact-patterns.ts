// Shared secret-detection patterns used by both the checkpoint hook
// (`electron/hook/redact.ts`) and Broadcast mode (`shared/broadcast.ts`).
//
// NOTE: Kept in `shared/` with zero Node/Electron dependencies so both plain
// Node outputs (hook) and the renderer can bundle it.

export type RedactRule = [RegExp, string];

export interface RedactTokens {
  /** Replacement for generic passwords, tokens, and secrets. */
  secret: string;
  /** Replacement for API keys / personal access tokens. Defaults to `secret`. */
  key?: string;
  /** Replacement for JWTs. Defaults to `secret`. */
  jwt?: string;
  /** Replacement for PEM/PGP blocks (`$1` holds the header label). */
  pemPrefix?: string;
}

/** Option names whose value is a secret, as `--name value` or `--name=value`. */
const SECRET_FLAG =
  /(--(?:password|passwd|pass|token|api-key|apikey|secret|client-secret|access-token|auth-token)(?:=|\s+))(["']?)(?!-)(?!\[REDACTED|••••)[^\s"']+/gi;

/** Build ordered `[RegExp, replacement]` rules with caller-chosen tokens. */
export function buildSecretRules(tokens: RedactTokens): RedactRule[] {
  const S = tokens.secret;
  const K = tokens.key ?? S;
  const J = tokens.jwt ?? S;
  const P = tokens.pemPrefix ?? `${S} $1`;

  return [
    // PEM and PGP armour, terminated or not: a key cut off mid-paste is still
    // a key.
    [/-----BEGIN ([A-Z0-9 ]+)-----[\s\S]*?(?:-----END \1-----|$)/g, P],
    // lanework's own tokens.
    [/\blw_(?:reg|mch|dev|code)_[A-Za-z0-9_-]+/g, K],
    // Stripe: secret, restricted, publishable keys and webhook secrets.
    [/\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{10,}/g, K],
    [/\bwhsec_[A-Za-z0-9]{16,}/g, K],
    // OpenAI, Anthropic and other `sk-` keys.
    [
      /\b(?:sk|pk|rk)-(?:ant-|proj-|live-|test-|svcacct-|admin-)?[A-Za-z0-9_-]{16,}/g,
      K,
    ],
    // GitHub.
    [/\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}/g, K],
    [/\bgithub_pat_[A-Za-z0-9_]{20,}/g, K],
    // GitLab.
    [/\bgl(?:pat|dt|rt|ptt|cbt|imt|oas|soat|ft|agent)-[A-Za-z0-9_-]{16,}/g, K],
    // npm, Hugging Face, PyPI.
    [/\bnpm_[A-Za-z0-9]{20,}/g, K],
    [/\bhf_[A-Za-z0-9]{20,}/g, K],
    [/\bpypi-[A-Za-z0-9_-]{30,}/g, K],
    // Slack tokens and webhooks.
    [/\bxox[abposre]-[A-Za-z0-9-]{10,}/g, K],
    [/\bxapp-[A-Za-z0-9-]{10,}/g, K],
    [/\bhooks\.slack\.com\/services\/[A-Za-z0-9/_-]+/g, `hooks.slack.com/${S}`],
    // AWS access key ids; their secrets are caught by the KEY=value rule.
    [/\b(?:AKIA|ASIA|ABIA|ACCA)[A-Z0-9]{16}\b/g, K],
    // Google API keys and OAuth access tokens.
    [/\bAIza[0-9A-Za-z_-]{30,}/g, K],
    [/\bya29\.[A-Za-z0-9_-]{20,}/g, K],
    // JWTs.
    [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, J],
    // Authorization headers.
    [
      /\b(Bearer|Basic)\s+(?!\[REDACTED|••••)[A-Za-z0-9._~+/=-]{12,}/gi,
      `$1 ${S}`,
    ],
    [
      /(\bAuthorization\s*[:=]\s*["']?(?:[A-Za-z]+\s+)?)(?!\[REDACTED|••••)[^\s"',;]{8,}/gi,
      `$1${S}`,
    ],
    // `user:password@host` in URLs (database URLs included), and a long
    // user-only part, which is a token: `https://<token>@github.com`.
    [/(\b[a-z][a-z0-9+.-]*:\/\/)[^\s/:@]+:[^\s/@]+@/gi, `$1${S}@`],
    [/(\b[a-z][a-z0-9+.-]*:\/\/)[^\s/:@]{16,}@/gi, `$1${S}@`],
    // `curl -u user:pass`, `curl --user user:pass`.
    [/((?:^|\s)(?:-u|--user)(?:=|\s*))(["']?)[^\s"':]+:[^\s"']+/g, `$1$2${S}`],
    // `docker login -p X`, `sshpass -p X`: `-p` is a password only there.
    [
      /(\b(?:docker|podman|nerdctl|helm)\s+(?:registry\s+)?login\b[^\n]*?\s-p\s*)(["']?)(?!-)[^\s"']+/g,
      `$1$2${S}`,
    ],
    [/(\bsshpass\s+(?:-\w+\s+)*?-p\s*)(["']?)(?!-)[^\s"']+/g, `$1$2${S}`],
    // `mysql -pX`: the password is glued to `-p`; a bare `-p` prompts.
    [
      /(\b(?:mysql|mysqldump|mysqladmin|mariadb|mariadb-dump)\b[^\n]*?\s-p)(["']?)(?![\s"'-])[^\s"']+/g,
      `$1$2${S}`,
    ],
    // `--password=X`, `--token X` and friends.
    [SECRET_FLAG, `$1$2${S}`],
    // KEY=value / "secret": "value" style assignments.
    [
      /\b([A-Za-z0-9_]*(?:api[_-]?key|secret|passw(?:or)?d|passphrase|token|credential|private[_-]?key|access[_-]?key|auth[_-]?key)[A-Za-z0-9_]*)(["']?\s*[:=]\s*["']?)(?!\[REDACTED|••••)[^\s"',;]{6,}/gi,
      `$1$2${S}`,
    ],
  ];
}
