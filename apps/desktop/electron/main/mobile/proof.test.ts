// Run with `bun test ./electron/main/mobile/proof.test.ts` from apps/desktop.
//
// The byte rules of pairing and ticket proofs (BE-40), checked against the
// contracts' own test vectors: `fixtures/auth-v1.json` is a copy of
// `fixtures/mobile/vectors/auth-v1.json` in github.com/lanework-dev/contracts
// at commit bc2922d (public values only; the private key was thrown away).
// ECDSA signatures are random, so these tests verify the vector's signatures
// and compare every other byte for byte.
//
// `fixtures/command-proof-v1.json` is a copy of the contracts'
// `fixtures/mobile/vectors/command-proof-v1.json` (BE-07,
// tag v0.10.1): signed command proofs from a published test key,
// so the phone and the desktop agree on the same bytes.
import assert from "node:assert/strict";
import { generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  MOBILE_SUBPROTOCOL,
  PAIR_PROOF_LAYOUT,
  TICKET_SUBPROTOCOL_PREFIX,
} from "@lanework/contracts";
import {
  base32,
  canonicalJson,
  fromBase64url,
  pairProofMessage,
  paramsHashOf,
  parseCommandProof,
  parseTicketProof,
  sasOf,
  thumbprintOf,
  ticketFromProtocols,
  verifyCommandProof,
  verifyEs256,
  verifyTicketProof,
} from "./proof";

const vectors = JSON.parse(
  readFileSync(
    fileURLToPath(new URL("./fixtures/auth-v1.json", import.meta.url)),
    "utf8",
  ),
);
const key = vectors.devicePublicKey;
const nonce = Buffer.from(vectors.pairing.nonce, "base64url");

test("the pair proof message is the 132 bytes of the vector", () => {
  const message = pairProofMessage(vectors.pairing.secret, nonce, key);
  assert.ok(message);
  assert.equal(message.length, vectors.pairing.signingInputLength);
  assert.equal(message.toString("hex"), vectors.pairing.signingInputHex);
  assert.equal(message.subarray(0, 10).toString("ascii"), PAIR_PROOF_LAYOUT);
});

test("the vector's pair signature verifies, and a changed byte does not", () => {
  const message = pairProofMessage(vectors.pairing.secret, nonce, key);
  assert.ok(message);
  assert.equal(verifyEs256(key, message, vectors.pairing.signature), true);
  const other = Buffer.from(message);
  other[20] = (other[20] ?? 0) ^ 1;
  assert.equal(verifyEs256(key, other, vectors.pairing.signature), false);
});

test("the SAS is 859483 for the vector's secret, key and pin", () => {
  assert.equal(
    sasOf(vectors.pairing.secret, key, vectors.pairing.pin),
    vectors.sas.digits,
  );
  assert.equal(sasOf(vectors.pairing.secret, key, "short"), null);
});

test("the thumbprint is the vector's jkt", () => {
  assert.equal(thumbprintOf(key), vectors.ticketProof.jkt);
});

test("the vector's ticket proof parses and verifies at its own iat", () => {
  const proof = vectors.ticketProof;
  const parsed = parseTicketProof(proof.compact);
  assert.ok(parsed);
  assert.equal(parsed.signingInput, proof.signingInput);
  assert.deepEqual(parsed.proof.header, proof.header);
  assert.deepEqual(parsed.proof.payload, proof.payload);
  assert.equal(
    verifyTicketProof(parsed, key, proof.header.kid, proof.payload.iat),
    null,
  );
});

test("a ticket proof outside the skew, for another device or key is refused", () => {
  const proof = vectors.ticketProof;
  const parsed = parseTicketProof(proof.compact);
  assert.ok(parsed);
  const iat = proof.payload.iat;
  assert.equal(
    verifyTicketProof(parsed, key, proof.header.kid, iat + 61),
    "skew",
  );
  assert.equal(
    verifyTicketProof(parsed, key, proof.header.kid, iat - 61),
    "skew",
  );
  assert.equal(
    verifyTicketProof(parsed, key, "other-device-id", iat),
    "device",
  );
  // A different key cannot have signed it.
  const wrong = { ...key, x: key.y, y: key.x };
  assert.equal(
    verifyTicketProof(parsed, wrong, proof.header.kid, iat),
    "signature",
  );
});

test("a signature is checked over the parts as received", () => {
  const proof = vectors.ticketProof;
  const [head, , signature] = proof.compact.split(".");
  // Same JSON, different spacing: the bytes differ, so the signature fails.
  const spaced = Buffer.from(
    JSON.stringify(proof.payload, null, 1),
    "utf8",
  ).toString("base64url");
  const parsed = parseTicketProof(`${head}.${spaced}.${signature}`);
  assert.ok(parsed);
  assert.equal(
    verifyTicketProof(parsed, key, proof.header.kid, proof.payload.iat),
    "signature",
  );
});

test("typ JWT, a missing kid and junk are not ticket proofs", () => {
  const proof = vectors.ticketProof;
  const part = (value: unknown): string =>
    Buffer.from(JSON.stringify(value)).toString("base64url");
  const signature = proof.compact.split(".")[2];
  assert.equal(
    parseTicketProof(
      `${part({ alg: "ES256", typ: "JWT", kid: proof.header.kid })}.${part(proof.payload)}.${signature}`,
    ),
    null,
  );
  assert.equal(
    parseTicketProof(
      `${part({ alg: "ES256", typ: "lw-ticket+jwt" })}.${part(proof.payload)}.${signature}`,
    ),
    null,
  );
  assert.equal(parseTicketProof(""), null);
  assert.equal(parseTicketProof("a.b"), null);
  assert.equal(parseTicketProof(`${"a".repeat(2_000)}.b.c`), null);
});

test("the ticket comes from the subprotocol header, exactly one of it", () => {
  const ticket = "A".repeat(43);
  const read = (header: string | undefined) =>
    ticketFromProtocols(header, MOBILE_SUBPROTOCOL, TICKET_SUBPROTOCOL_PREFIX);
  assert.equal(read(`lw.v1, ticket.${ticket}`), ticket);
  assert.equal(read(`ticket.${ticket},lw.v1`), ticket);
  assert.equal(read(`ticket.${ticket}`), null);
  assert.equal(read("lw.v1"), null);
  assert.equal(read(undefined), null);
  assert.equal(read(`lw.v1, ticket.${ticket}, ticket.${ticket}`), null);
  assert.equal(read(`lw.v1, ticket.${"A".repeat(42)}`), null);
});

test("base32 is RFC 4648 without padding: 16 bytes make 26 characters", () => {
  assert.equal(base32(Buffer.from("foobar")), "MZXW6YTBOI");
  assert.equal(base32(Buffer.alloc(16)).length, 26);
  assert.match(base32(Buffer.alloc(16, 255)), /^[A-Z2-7]{26}$/);
});

test("base64url is read only in its canonical form", () => {
  assert.equal(fromBase64url("AAECAw")?.length, 4);
  assert.equal(fromBase64url("AAECAw=="), null);
  assert.equal(fromBase64url("AAEC+w"), null);
  assert.equal(fromBase64url("AAECAx"), null);
});

// ── Command proofs (BE-39 slice 4) ────────────────────────────────────────

test("canonical JSON sorts keys, drops spaces and prints numbers as ECMAScript does", () => {
  assert.equal(
    canonicalJson({ b: 1, a: [2, { d: 0, c: null }] }),
    '{"a":[2,{"c":null,"d":0}],"b":1}',
  );
  assert.equal(canonicalJson({}), "{}");
  assert.equal(canonicalJson([]), "[]");
  assert.equal(canonicalJson(-0), "0");
  assert.equal(canonicalJson(1e21), "1e+21");
  assert.equal(canonicalJson(0.000001), "0.000001");
  assert.equal(canonicalJson(1e-7), "1e-7");
  assert.equal(canonicalJson(4.5), "4.5");
  assert.throws(() => canonicalJson(Number.NaN));
  assert.throws(() => canonicalJson(Number.POSITIVE_INFINITY));
  assert.throws(() => canonicalJson(undefined));
});

test("canonical JSON is the RFC 8785 example", () => {
  // RFC 8785 section 3.2.2: literals first, numbers as ECMAScript prints them.
  const input = JSON.parse(
    '{"numbers":[333333333.33333329,1E30,4.50,2e-3,0.000000000000000000000000001],"literals":[null,true,false],"string":"a\\u000Fb"}',
  );
  const text = canonicalJson(input);
  assert.ok(
    text.startsWith(
      '{"literals":[null,true,false],"numbers":[333333333.3333333,1e+30,4.5,0.002,1e-27],"string":',
    ),
  );
  // The control character is written as a lower case \\u000f escape.
  assert.ok(text.includes("a\\u000fb"));
  assert.deepEqual(JSON.parse(text), input);
});

test("canonical JSON sorts keys by UTF-16 code units, not code points", () => {
  // RFC 8785 section 3.2.3: a lone high-plane character sorts before U+FB33.
  const keys = [
    "\u20ac",
    "\r",
    "\ufb33",
    "1",
    "\ud83d\ude00",
    "\u0080",
    "\u00f6",
  ];
  const object = Object.fromEntries(keys.map((key) => [key, 0]));
  // NOTE: Read the order from the text itself: `Object.keys` of a parsed
  // object puts an integer-like key ("1") first whatever the text says.
  const expected = [
    "\r",
    "1",
    "\u0080",
    "\u00f6",
    "\u20ac",
    "\ud83d\ude00",
    "\ufb33",
  ];
  assert.equal(
    canonicalJson(object),
    `{${expected.map((key) => `${JSON.stringify(key)}:0`).join(",")}}`,
  );
});

test("canonical JSON keeps unicode text as is and escapes control characters", () => {
  assert.equal(canonicalJson("héllo 😀"), '"héllo 😀"');
  assert.equal(canonicalJson('a\u0007b\tc"d\\'), '"a\\u0007b\\tc\\"d\\\\"');
});

const deviceId = "AAAAAAAAAAAAAAAAAAAAAA";
const pair = generateKeyPairSync("ec", { namedCurve: "P-256" });
const exported = pair.publicKey.export({ format: "jwk" });
const deviceKey = {
  kty: "EC" as const,
  crv: "P-256" as const,
  x: String(exported.x),
  y: String(exported.y),
};
const command = {
  method: "sessions.send",
  params: {
    clientId: "00000000-0000-4000-8000-000000000001",
    project: "p",
    conversation: "c",
    text: "héllo",
  },
};

function signed(
  over: { header?: object; payload?: object } = {},
  withParams: object = command.params,
) {
  const header = {
    alg: "ES256",
    typ: "lw-command+jwt",
    kid: deviceId,
    ...over.header,
  };
  const payload = {
    htm: "WS",
    htu: "/v1/socket",
    iat: 1_800_000_000,
    jti: randomBytes(16).toString("base64url"),
    did: deviceId,
    jkt: thumbprintOf(deviceKey),
    method: command.method,
    cid: command.params.clientId,
    ph: paramsHashOf(withParams),
    ...over.payload,
  };
  const input = `${Buffer.from(JSON.stringify(header)).toString("base64url")}.${Buffer.from(JSON.stringify(payload)).toString("base64url")}`;
  const signature = sign("sha256", Buffer.from(input), {
    key: pair.privateKey,
    dsaEncoding: "ieee-p1363",
  }).toString("base64url");
  return `${input}.${signature}`;
}

const check = (compact: string, at = 1_800_000_000, over = command) => {
  const parsed = parseCommandProof(compact);
  assert.ok(parsed, "the proof parses");
  return verifyCommandProof(parsed, deviceKey, deviceId, at, over);
};

test("a good command proof verifies", () => {
  assert.equal(check(signed()), null);
  assert.equal(check(signed(), 1_800_000_060), null);
});

test("a command proof is refused for each thing that is wrong with it", () => {
  assert.equal(
    check(signed({ payload: { method: "sessions.stop" } })),
    "method",
  );
  assert.equal(
    check(
      signed({
        payload: { cid: "00000000-0000-4000-8000-000000000000" },
      }),
    ),
    "client",
  );
  assert.equal(check(signed({ payload: { ph: paramsHashOf({}) } })), "params");
  assert.equal(
    check(signed({ header: { kid: "BBBBBBBBBBBBBBBBBBBBBB" } })),
    "device",
  );
  assert.equal(check(signed({ payload: { jkt: "J".repeat(43) } })), "key");
  assert.equal(check(signed(), 1_800_000_061), "skew");
  assert.equal(check(signed(), 1_799_999_939), "skew");
  const other = signed();
  const forged = `${other.split(".").slice(0, 2).join(".")}.${"A".repeat(86)}`;
  assert.equal(check(forged), "signature");
  // The params in the frame are not the ones that were signed.
  assert.equal(
    check(signed(), 1_800_000_000, {
      method: command.method,
      params: { ...command.params, text: "other" },
    }),
    "params",
  );
});

test("a command proof of the wrong shape does not parse", () => {
  assert.equal(parseCommandProof(undefined), null);
  assert.equal(parseCommandProof(""), null);
  assert.equal(parseCommandProof("a.b"), null);
  assert.equal(parseCommandProof(signed({ header: { typ: "JWT" } })), null);
  assert.equal(parseCommandProof(signed({ header: { alg: "none" } })), null);
  assert.equal(
    parseCommandProof(signed({ payload: { htu: "/v1/ticket" } })),
    null,
  );
  // A ticket proof is not a command proof.
  assert.equal(
    parseCommandProof(signed({ header: { typ: "lw-ticket+jwt" } })),
    null,
  );
});

// ── Command-proof vectors (contracts BE-07) ──────────────────────────────

const commands = JSON.parse(
  readFileSync(
    fileURLToPath(new URL("./fixtures/command-proof-v1.json", import.meta.url)),
    "utf8",
  ),
);
const commandKey = {
  kty: "EC" as const,
  crv: "P-256" as const,
  x: commands.key.x,
  y: commands.key.y,
};

test("the command vectors' key has the thumbprint they carry", () => {
  assert.equal(thumbprintOf(commandKey), commands.jkt);
  assert.equal(commands.vectors.length, 2);
});

for (const vector of commands.vectors) {
  test(`command vector "${vector.name}" is the desktop's own bytes and verifies`, () => {
    assert.equal(canonicalJson(vector.params), vector.canonical);
    assert.equal(paramsHashOf(vector.params), vector.ph);
    const parsed = parseCommandProof(vector.compact);
    assert.ok(parsed);
    assert.equal(parsed.signingInput, vector.signingInput);
    assert.deepEqual(parsed.proof, {
      header: vector.header,
      payload: vector.payload,
    });
    const command = { method: vector.method, params: vector.params };
    assert.equal(
      verifyCommandProof(
        parsed,
        commandKey,
        commands.deviceId,
        vector.payload.iat,
        command,
      ),
      null,
    );
    // The same proof for other params, another method or another device is
    // refused for that reason.
    assert.equal(
      verifyCommandProof(
        parsed,
        commandKey,
        commands.deviceId,
        vector.payload.iat,
        {
          ...command,
          params: { ...vector.params, text: `${vector.params.text}!` },
        },
      ),
      "params",
    );
    assert.equal(
      verifyCommandProof(
        parsed,
        commandKey,
        commands.deviceId,
        vector.payload.iat,
        {
          ...command,
          method: "sessions.stop",
        },
      ),
      "method",
    );
    assert.equal(
      verifyCommandProof(
        parsed,
        commandKey,
        "b3RoZXItZGV2aWNlLTAwMDE",
        vector.payload.iat,
        command,
      ),
      "device",
    );
  });
}
