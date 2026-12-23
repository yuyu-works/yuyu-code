// The signature a company server asks for with each token request of a sign-in it renews. It shows
// that the request was made just now, by the app that signed in, and covers its exact bytes.

import { concatBytes, decodeHex, encodeBase64, encodeBase64Url, utf8Encode } from './BaseEncoding';
import { currentCryptoPrimitives } from './Primitives';
import { encodeTeamCbor, TeamCborValue } from './TeamCbor';

export const SESSION_PROOF_HEADER: string = 'Yuyu-Session-Proof';

const SESSION_PROOF_DOMAIN: string = 'yuyu-instance/v1/session-proof\u0000';
const SESSION_PROOF_NONCE_BYTES: number = 16;

export interface SessionProofInput {
  /** The private key made for this one sign-in, never a team device's. */
  seed: Uint8Array;
  instanceId: string;
  path: string;
  /** The body as it is sent. */
  body: string;
  /** Unix seconds by the server's clock. */
  time: number;
  /** Tests only. Every request, a repeated one too, needs a number of its own. */
  nonce?: Uint8Array;
}

/** The header's value for a POST. */
export async function signSessionProof(input: SessionProofInput): Promise<string> {
  const crypto = currentCryptoPrimitives();
  const payload = encodeTeamCbor(TeamCborValue.fields([
    TeamCborValue.bytes(decodeHex(input.instanceId.split('-').join(''))),
    TeamCborValue.text('POST'),
    TeamCborValue.text(input.path),
    TeamCborValue.bytes(await crypto.sha256(utf8Encode(input.body))),
    TeamCborValue.uint(input.time),
    TeamCborValue.bytes(input.nonce ?? crypto.randomBytes(SESSION_PROOF_NONCE_BYTES)),
  ]), true);
  const signature = await crypto.ed25519Sign(
    input.seed, concatBytes([utf8Encode(SESSION_PROOF_DOMAIN), payload]));
  return `${encodeBase64(payload)}.${encodeBase64(signature)}`;
}

/** What a sign-in starts with, so that only the holder of the key can finish it. */
export async function sessionKeyHash(publicKey: Uint8Array): Promise<string> {
  return encodeBase64Url(await currentCryptoPrimitives().sha256(publicKey));
}
