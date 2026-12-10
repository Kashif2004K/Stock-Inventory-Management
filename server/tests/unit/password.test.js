import { describe, expect, it } from 'vitest';
import { hashPassword, verifyPassword } from '../../src/shared/auth/password.js';

describe('password hashing', () => {
  it('hashes passwords with a salted, verifiable scrypt digest', async () => {
    const password = 'correct horse battery staple';
    const encodedHash = await hashPassword(password);

    expect(encodedHash).toMatch(/^scrypt\$32768\$8\$1\$/);
    expect(await verifyPassword(password, encodedHash)).toBe(true);
    expect(await verifyPassword('incorrect password', encodedHash)).toBe(false);
    expect(await verifyPassword(password, 'invalid-hash')).toBe(false);
  });
});
