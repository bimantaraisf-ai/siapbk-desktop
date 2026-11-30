import { chacha20poly1305 } from '@noble/ciphers/chacha.js';
import { x25519 } from '@noble/curves/ed25519.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';

export const ASSESSMENT_HKDF_INFO = 'sigurubk-assessment-v1';

export interface EncryptedAssessmentPacket {
  epk: string;
  nonce: string;
  ciphertext: string;
}

const INFO_BYTES = new TextEncoder().encode(ASSESSMENT_HKDF_INFO);

export function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export function fromBase64Url(input: string): Uint8Array {
  const clean = input.trim();
  if (!clean || !/^[A-Za-z0-9_-]+$/.test(clean) || clean.length % 4 === 1) {
    throw new Error('Kunci Base64URL tidak valid.');
  }
  const padLen = (4 - (clean.length % 4)) % 4;
  const b64 = clean.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat(padLen);
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export function extractPublicKeyFromHash(hash: string): string {
  const trimmed = hash.startsWith('#') ? hash.slice(1) : hash;
  if (!trimmed) return '';
  const params = new URLSearchParams(trimmed);
  const pk = params.get('pk')?.trim() ?? '';
  if (!pk) return '';
  const bytes = fromBase64Url(pk);
  if (bytes.length !== 32) {
    throw new Error('Panjang kunci publik sesi harus 32 byte.');
  }
  return pk;
}

export function extractSessionTokenFromLocation(hash: string, search = ''): string {
  for (const raw of [hash.startsWith('#') ? hash.slice(1) : hash, search.startsWith('?') ? search.slice(1) : search]) {
    if (!raw) continue;
    const params = new URLSearchParams(raw);
    const token = (params.get('t') ?? params.get('token') ?? '').trim();
    if (token) return token;
  }
  return '';
}

function concatBytes(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

function defaultRandomBytes(len: number): Uint8Array {
  const rng = globalThis.crypto;
  if (!rng || typeof rng.getRandomValues !== 'function') {
    throw new Error('CSPRNG browser (crypto.getRandomValues) tidak tersedia.');
  }
  const buf = new Uint8Array(len);
  rng.getRandomValues(buf);
  return buf;
}

/**
 * Mengenkripsi payload JSON asesmen menggunakan X25519 + HKDF-SHA256 + ChaCha20-Poly1305
 * tanpa window.crypto.subtle agar 100% berjalan di HTTP LAN lokal HP siswa.
 */
export function encryptAssessmentSubmission(
  payload: unknown,
  serverPkBase64Url: string,
  randomBytes: (len: number) => Uint8Array = defaultRandomBytes,
): EncryptedAssessmentPacket {
  const serverPk = fromBase64Url(serverPkBase64Url);
  if (serverPk.length !== 32) {
    throw new Error('Kunci publik sesi tidak valid.');
  }

  const clientSeed = randomBytes(32);
  const nonce = randomBytes(12);
  if (clientSeed.length !== 32 || nonce.length !== 12) {
    throw new Error('Panjang acak kunci atau nonce tidak sesuai.');
  }

  const { secretKey: clientSk, publicKey: clientPk } = x25519.keygen(clientSeed);
  let sharedSecret: Uint8Array | null = null;
  let aeadKey: Uint8Array | null = null;

  try {
    sharedSecret = x25519.getSharedSecret(clientSk, serverPk);
    aeadKey = hkdf(sha256, sharedSecret, nonce, INFO_BYTES, 32);
    const aad = concatBytes(clientPk, serverPk);
    const plaintext = new TextEncoder().encode(JSON.stringify(payload));
    const ciphertext = chacha20poly1305(aeadKey, nonce, aad).encrypt(plaintext);
    plaintext.fill(0);

    return {
      epk: toBase64Url(clientPk),
      nonce: toBase64Url(nonce),
      ciphertext: toBase64Url(ciphertext),
    };
  } finally {
    clientSeed.fill(0);
    clientSk.fill(0);
    sharedSecret?.fill(0);
    aeadKey?.fill(0);
  }
}
