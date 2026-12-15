import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { NodeEnvelopeCipher } from '../src/adapters/crypto/NodeEnvelopeCipher.ts';

const masterKey = () => randomBytes(32);
const AAD = 'provider-key|owner-1|gemini|rec-1';

describe('NodeEnvelopeCipher', () => {
  it('round-trips a secret', async () => {
    const cipher = new NodeEnvelopeCipher(masterKey());
    const enc = await cipher.encryptSecret('sk-secret-value', AAD);
    expect(enc.ciphertext).not.toContain('sk-secret-value');
    await expect(cipher.decryptSecret(enc, AAD)).resolves.toBe('sk-secret-value');
  });

  it('produces different ciphertexts for the same plaintext (random DEK/nonce)', async () => {
    const cipher = new NodeEnvelopeCipher(masterKey());
    const a = await cipher.encryptSecret('same', AAD);
    const b = await cipher.encryptSecret('same', AAD);
    expect(a.ciphertext).not.toBe(b.ciphertext);
    expect(a.wrappedDek).not.toBe(b.wrappedDek);
  });

  it('fails with a different AAD', async () => {
    const cipher = new NodeEnvelopeCipher(masterKey());
    const enc = await cipher.encryptSecret('sk-x', AAD);
    await expect(cipher.decryptSecret(enc, AAD + '|other')).rejects.toThrow('decryption failed');
  });

  it('fails with the wrong master key', async () => {
    const enc = await new NodeEnvelopeCipher(masterKey()).encryptSecret('sk-x', AAD);
    await expect(new NodeEnvelopeCipher(masterKey()).decryptSecret(enc, AAD)).rejects.toThrow(
      'decryption failed',
    );
  });

  it('fails on tampered ciphertext', async () => {
    const cipher = new NodeEnvelopeCipher(masterKey());
    const enc = await cipher.encryptSecret('sk-x', AAD);
    const tampered = { ...enc, ciphertext: Buffer.from('tampered-bytes').toString('base64') };
    await expect(cipher.decryptSecret(tampered, AAD)).rejects.toThrow('decryption failed');
  });

  it('accepts base64 and hex master keys, rejects wrong lengths', async () => {
    const key = masterKey();
    const byB64 = NodeEnvelopeCipher.fromEncoded(key.toString('base64'));
    const byHex = NodeEnvelopeCipher.fromEncoded(key.toString('hex'));
    const enc = await byB64.encryptSecret('sk-x', AAD);
    await expect(byHex.decryptSecret(enc, AAD)).resolves.toBe('sk-x');
    expect(() => new NodeEnvelopeCipher(Buffer.alloc(16))).toThrow(/32 bytes/);
  });
});
