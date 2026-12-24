// File names that hold secrets by convention. Used by the checkpoint hook
// (what never leaves the machine) and by orchestration (what is never kept in
// a git ref). No imports, so both sides can load it.

/**
 * File names that hold secrets by convention: never in a WIP snapshot or a saved ref.
 *
 * Matched against the base name, case-insensitively. `.env.example` and its
 * kin are templates, not secrets.
 */
const SECRET_FILES = [
  /^\.env(?!\.(?:example|sample|template|dist|defaults)$)(?:\..*)?$/,
  /\.(?:pem|key|p12|pfx|jks|keystore|kdbx|ppk|asc|gpg)$/,
  /^id_(?:rsa|dsa|ecdsa|ed25519)(?:[._-].*)?$/,
  /\.tfstate(?:\..*)?$/,
  /\.tfvars(?:\.json)?$/,
  /^service[-_]?account.*\.json$/,
  /^credentials.*\.json$/,
  /^client_secret.*\.json$/,
  /^(?:\.envrc|\.npmrc|\.pypirc|\.netrc|_netrc|\.git-credentials|\.htpasswd|\.pgpass|\.dockercfg|\.s3cfg|\.boto)$/,
];

/** Whether `path` (repo-relative) names a file that holds secrets. */
export function isSecretFile(path: string): boolean {
  const name = (path.split("/").at(-1) ?? path).toLowerCase();
  return SECRET_FILES.some((pattern) => pattern.test(name));
}
