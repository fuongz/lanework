// The gateway's TLS identity (BE-39): one self-signed ECDSA P-256 certificate
// per install, and its SPKI pin. The only file that imports the X.509 library.
//
// NOTE: The pin is the hash of the certificate's SubjectPublicKeyInfo, not of
// the certificate, so a renewed certificate on the same key keeps every
// paired phone valid. A phone checks the pin, never the name or a CA, so the
// certificate's subject and SAN are informational.
//
// NOTE: `reflect-metadata` is imported here and nowhere else: the library's
// dependency injection (tsyringe) throws at load without that polyfill, which
// the bundle only shows when the app boots. It stays the first import: the
// polyfill must run before the library does.
//
// NOTE: Electron-free. The caller hands in `seal` and `open` (Electron's
// `safeStorage`), so the private key is never written in plaintext and this
// file is exercised without Electron.
import {
  createHash,
  createPrivateKey,
  KeyObject,
  randomBytes,
  webcrypto,
  X509Certificate,
} from "node:crypto";
import { readFile } from "node:fs/promises";
import "reflect-metadata";
import * as x509 from "@peculiar/x509";
import { writeAtomic } from "../write-atomic";

x509.cryptoProvider.set(webcrypto as unknown as Crypto);

const VALID_YEARS = 10;
const SERVER_AUTH = "1.3.6.1.5.5.7.3.1";

export interface Identity {
  /** PKCS#8 PEM. Kept in memory for the listener, never logged. */
  key: string;
  /** X.509 PEM, public. */
  cert: string;
  /** Base64url SHA-256 of the SPKI DER: 43 characters, no padding. */
  pin: string;
}

/** The pin of `certPem`'s public key, as `PairingLink.pin` documents it. */
export function spkiPin(certPem: string): string {
  const spki = new X509Certificate(certPem).publicKey.export({
    type: "spki",
    format: "der",
  });
  return createHash("sha256").update(spki).digest("base64url");
}

/** A fresh P-256 key and a ten-year self-signed certificate for it. */
export async function generateIdentity(host: string): Promise<Identity> {
  const keys = await webcrypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    true,
    ["sign", "verify"],
  );
  const now = new Date();
  const until = new Date(now);
  until.setFullYear(now.getFullYear() + VALID_YEARS);
  // NOTE: A leading 01 keeps the serial a positive DER integer.
  const serialNumber = `01${randomBytes(15).toString("hex")}`;
  const names: x509.JsonGeneralName[] = [{ type: "dns", value: "localhost" }];
  if (host && host !== "localhost") names.push({ type: "dns", value: host });
  const certificate = await x509.X509CertificateGenerator.createSelfSigned({
    serialNumber,
    name: "CN=Lanework desktop",
    notBefore: now,
    notAfter: until,
    signingAlgorithm: { name: "ECDSA", hash: "SHA-256" },
    keys: keys as unknown as CryptoKeyPair,
    extensions: [
      new x509.BasicConstraintsExtension(false, undefined, true),
      new x509.KeyUsagesExtension(x509.KeyUsageFlags.digitalSignature, true),
      new x509.ExtendedKeyUsageExtension([SERVER_AUTH], false),
      new x509.SubjectAlternativeNameExtension(names, false),
    ],
  });
  const key = KeyObject.from(keys.privateKey).export({
    type: "pkcs8",
    format: "pem",
  });
  const cert = certificate.toString("pem");
  return { key: String(key), cert, pin: spkiPin(cert) };
}

/** What `identity.json` holds: the key sealed, the certificate plain. */
interface Stored {
  v: 1;
  /** Base64 of the sealed PKCS#8 PEM. */
  key: string;
  cert: string;
}

export interface IdentityStore {
  file: string;
  /** Encrypt text for the disk (`safeStorage.encryptString`). */
  seal: (text: string) => Buffer;
  /** The reverse; throws when the keychain no longer has the key. */
  open: (data: Buffer) => string;
  /** The host name for the certificate's SAN. */
  host: string;
}

async function read(store: IdentityStore): Promise<Identity | null> {
  try {
    const stored = JSON.parse(await readFile(store.file, "utf8")) as Stored;
    if (stored?.v !== 1) return null;
    const key = store.open(Buffer.from(stored.key, "base64"));
    const cert = new X509Certificate(stored.cert);
    if (!cert.checkPrivateKey(createPrivateKey(key))) return null;
    return { key, cert: stored.cert, pin: spkiPin(stored.cert) };
  } catch {
    return null;
  }
}

/**
 * This install's identity, made on the first call and kept after that.
 *
 * NOTE: A file that cannot be read back (the keychain lost its entry, the file
 * was cut short) is replaced by a new identity: the old key is unrecoverable,
 * so every paired phone sees a new pin and pairs again.
 *
 * @throws When a new identity cannot be made or saved.
 */
export async function loadOrCreateIdentity(
  store: IdentityStore,
): Promise<Identity> {
  const existing = await read(store);
  if (existing) return existing;
  const identity = await generateIdentity(store.host);
  const stored: Stored = {
    v: 1,
    key: store.seal(identity.key).toString("base64"),
    cert: identity.cert,
  };
  await writeAtomic(store.file, `${JSON.stringify(stored)}\n`, 0o700);
  return identity;
}
