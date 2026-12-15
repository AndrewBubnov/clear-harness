import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import type { EncryptedSecret } from '../../domain.ts';
import type { KeyEncryptionPort } from '../../ports.ts';

const b64 = (buf: Buffer): string => buf.toString('base64');
const unb64 = (s: string): Buffer => Buffer.from(s, 'base64');

/**
 * Envelope encryption with Node's built-in AES-256-GCM:
 * - a fresh random DEK encrypts the secret (bound to AAD),
 * - the DEK is wrapped (encrypted) by the KEK,
 * so rotating the KEK only re-wraps DEKs, and a future KMS adapter can
 * replace the wrapping step behind the same KeyEncryptionPort.
 */
export class NodeEnvelopeCipher implements KeyEncryptionPort {
  private readonly masterKey: Buffer;
  private readonly kekVersion: number;

  constructor(masterKey: Buffer, kekVersion = 1) {
    if (masterKey.length !== 32) {
      throw new Error(
        'AGENT_MASTER_KEY must decode to exactly 32 bytes. ' +
          'Generate one: node -e "console.log(require(\'crypto\').randomBytes(32).toString(\'base64\'))"',
      );
    }
    this.masterKey = masterKey;
    this.kekVersion = kekVersion;
  }

  static fromEncoded(encoded: string, kekVersion = 1): NodeEnvelopeCipher {
    const trimmed = encoded.trim();
    const isHex = /^[0-9a-fA-F]{64}$/.test(trimmed);
    const key = isHex ? Buffer.from(trimmed, 'hex') : Buffer.from(trimmed, 'base64');
    return new NodeEnvelopeCipher(key, kekVersion);
  }

  async encryptSecret(plaintext: string, aad: string): Promise<EncryptedSecret> {
    const dek = randomBytes(32);
    try {
      const nonce = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', dek, nonce);
      cipher.setAAD(Buffer.from(aad, 'utf8'));
      const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
      const tag = cipher.getAuthTag();

      const dekNonce = randomBytes(12);
      const wrap = createCipheriv('aes-256-gcm', this.masterKey, dekNonce);
      wrap.setAAD(Buffer.from(`kek:v${this.kekVersion}`, 'utf8'));
      const wrappedDek = Buffer.concat([wrap.update(dek), wrap.final()]);
      const dekTag = wrap.getAuthTag();

      return {
        ciphertext: b64(ciphertext),
        nonce: b64(nonce),
        tag: b64(tag),
        wrappedDek: b64(wrappedDek),
        dekNonce: b64(dekNonce),
        dekTag: b64(dekTag),
        kekVersion: this.kekVersion,
      };
    } finally {
      dek.fill(0);
    }
  }

  async decryptSecret(secret: EncryptedSecret, aad: string): Promise<string> {
    try {
      const unwrap = createDecipheriv(
        'aes-256-gcm',
        this.masterKey,
        unb64(secret.dekNonce),
      );
      unwrap.setAAD(Buffer.from(`kek:v${secret.kekVersion}`, 'utf8'));
      unwrap.setAuthTag(unb64(secret.dekTag));
      const dek = Buffer.concat([
        unwrap.update(unb64(secret.wrappedDek)),
        unwrap.final(),
      ]);
      try {
        const decipher = createDecipheriv('aes-256-gcm', dek, unb64(secret.nonce));
        decipher.setAAD(Buffer.from(aad, 'utf8'));
        decipher.setAuthTag(unb64(secret.tag));
        return Buffer.concat([
          decipher.update(unb64(secret.ciphertext)),
          decipher.final(),
        ]).toString('utf8');
      } finally {
        dek.fill(0);
      }
    } catch {
      // One generic error: never leak which check failed (padding/tag/key/AAD).
      throw new Error('decryption failed');
    }
  }
}
