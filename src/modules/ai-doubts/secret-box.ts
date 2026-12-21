import crypto from 'node:crypto';

/**
 * AES-256-GCM encryption for values stored in the database (the Claude API keys).
 * The key comes from AI_SETTINGS_ENCRYPTION_KEY: 32 random bytes, base64 encoded.
 * Stored format: `v1.<iv>.<tag>.<ciphertext>` (all base64).
 */
const ALGORITHM = 'aes-256-gcm';

export function parseEncryptionKey(keyBase64: string): Buffer {
  const key = Buffer.from(keyBase64, 'base64');
  if (key.length !== 32) {
    throw new Error('AI_SETTINGS_ENCRYPTION_KEY must be 32 random bytes encoded as base64');
  }
  return key;
}

export function encryptSecret(plaintext: string, keyBase64: string): string {
  const key = parseEncryptionKey(keyBase64);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return ['v1', iv.toString('base64'), tag.toString('base64'), ciphertext.toString('base64')].join('.');
}

export function decryptSecret(payload: string, keyBase64: string): string {
  const [version, ivB64, tagB64, dataB64] = payload.split('.');
  if (version !== 'v1' || !ivB64 || !tagB64 || !dataB64) {
    throw new Error('Unsupported encrypted secret format');
  }
  const key = parseEncryptionKey(keyBase64);
  const decipher = crypto.createDecipheriv(ALGORITHM, key, Buffer.from(ivB64, 'base64'));
  decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
  const plaintext = Buffer.concat([
    decipher.update(Buffer.from(dataB64, 'base64')),
    decipher.final(),
  ]);
  return plaintext.toString('utf8');
}
