import { isTauriRuntime, verifyDbPin } from './db';

const PIN_SALT = 'sigurubk-desktop-pin-v1:';
const BACKUP_MAGIC = 'SIGURUBK-BACKUP-V1';

export function isValidPinFormat(pin: string): boolean {
  return /^\d{6}$/.test(pin);
}

export async function hashPin(pin: string): Promise<string> {
  if (!isValidPinFormat(pin)) {
    throw new Error('PIN harus terdiri dari tepat 6 digit angka.');
  }
  const bytes = new TextEncoder().encode(`${PIN_SALT}${pin}`);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

export async function verifyPin(pin: string, expectedHash: string): Promise<boolean> {
  if (isTauriRuntime()) {
    if (!pin) return false;
    return verifyDbPin(pin);
  }
  if (!expectedHash) return true;
  if (!isValidPinFormat(pin)) return false;
  const candidate = await hashPin(pin);
  if (candidate.length !== expectedHash.length) return false;
  let diff = 0;
  for (let i = 0; i < candidate.length; i++) {
    diff |= candidate.charCodeAt(i) ^ expectedHash.charCodeAt(i);
  }
  return diff === 0;
}

export interface EncryptedBackupEnvelope {
  magic: typeof BACKUP_MAGIC;
  kdf: 'PBKDF2-SHA256';
  iterations: number;
  salt: string;
  iv: string;
  cipher: 'AES-256-GCM';
  payload: string;
}

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function fromBase64(b64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(b64);
  const buffer = new ArrayBuffer(binary.length);
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

async function deriveAesKey(passphrase: string, salt: Uint8Array<ArrayBuffer>, iterations: number): Promise<CryptoKey> {
  const baseKey = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(passphrase),
    'PBKDF2',
    false,
    ['deriveKey'],
  );
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations, hash: 'SHA-256' },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

export async function encryptBackupPayload(data: unknown, passphrase: string): Promise<string> {
  if (passphrase.trim().length < 4) {
    throw new Error('Kata sandi cadangan minimal 4 karakter.');
  }
  const iterations = 120_000;
  const salt = crypto.getRandomValues(new Uint8Array(new ArrayBuffer(16)));
  const iv = crypto.getRandomValues(new Uint8Array(new ArrayBuffer(12)));
  const key = await deriveAesKey(passphrase, salt, iterations);
  const plaintext = new TextEncoder().encode(JSON.stringify(data));
  const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plaintext);

  const envelope: EncryptedBackupEnvelope = {
    magic: BACKUP_MAGIC,
    kdf: 'PBKDF2-SHA256',
    iterations,
    salt: toBase64(salt),
    iv: toBase64(iv),
    cipher: 'AES-256-GCM',
    payload: toBase64(new Uint8Array(encrypted)),
  };
  return JSON.stringify(envelope, null, 2);
}

export async function decryptBackupPayload<T>(rawText: string, passphrase: string): Promise<T> {
  let parsed: Partial<EncryptedBackupEnvelope>;
  try {
    parsed = JSON.parse(rawText) as Partial<EncryptedBackupEnvelope>;
  } catch {
    throw new Error('Berkas bukan format cadangan .sigurubk yang valid.');
  }

  if (
    parsed.magic !== BACKUP_MAGIC ||
    parsed.cipher !== 'AES-256-GCM' ||
    typeof parsed.salt !== 'string' ||
    typeof parsed.iv !== 'string' ||
    typeof parsed.payload !== 'string' ||
    typeof parsed.iterations !== 'number'
  ) {
    throw new Error('Struktur berkas .sigurubk tidak dikenali.');
  }

  try {
    const key = await deriveAesKey(passphrase, fromBase64(parsed.salt), parsed.iterations);
    const decrypted = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: fromBase64(parsed.iv) },
      key,
      fromBase64(parsed.payload),
    );
    return JSON.parse(new TextDecoder().decode(decrypted)) as T;
  } catch {
    throw new Error('Kata sandi cadangan salah atau berkas telah rusak.');
  }
}
