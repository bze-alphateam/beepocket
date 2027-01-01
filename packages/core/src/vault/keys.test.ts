import { describe, expect, it } from 'vitest';
import { base64, bech32 } from '@scure/base';
import { deriveAccount, isBzeAddress, isKeyBzeAddress, shortAddress } from '../index';

const mnemonic = `${'abandon '.repeat(23)}art`;
const golden = [
  {
    address: 'bze1r5v5srda7xfth3hn2s26txvrcrntldjux0ts9g',
    pubKey: 'ArpmqEz3g5rxcqE+f8n15wCMuLyhWF+PO6+zA57aPB/d',
  },
  {
    address: 'bze1vtad8680vhdfqvxx0f2yaxa6agdylelm92sm6p',
    pubKey: 'A8Rwh1GVVSN9+PEXXnqiTh95gQdvksVh2oUG9yQol73Z',
  },
];

describe('deriveAccount', () => {
  it.each([0, 1])('matches the bzed golden values for index %i', (i) => {
    const acc = deriveAccount(mnemonic, i);
    expect(acc.index).toBe(i);
    expect(acc.address).toBe(golden[i]?.address);
    expect(base64.encode(acc.pubKey)).toBe(golden[i]?.pubKey);
    expect(acc.pubKey).toHaveLength(33);
    expect(acc.privKey).toHaveLength(32);
  });

  it('rejects invalid indexes', () => {
    expect(() => deriveAccount(mnemonic, -1)).toThrow(RangeError);
    expect(() => deriveAccount(mnemonic, 1.5)).toThrow(RangeError);
    expect(() => deriveAccount(mnemonic, 2 ** 31)).toThrow(RangeError);
  });
});

describe('isBzeAddress', () => {
  it('accepts the golden addresses', () => {
    for (const g of golden) expect(isBzeAddress(g.address)).toBe(true);
  });

  // The account of DAO #1: bech32('bze', sha256(sha256('module') || 'dao' || 0x00 ||
  // uint64be(1))), cosmos-sdk `address.Module("dao", sdk.Uint64ToBigEndian(1))`, 32 bytes.
  const DAO_1 = 'bze1fsv8555ywhurwvf60srv04656erguqs5z9e0x0a0x426kpnn445sgck0e5';

  it('accepts a 32-byte DAO account address, in either case', () => {
    expect(bech32.fromWords(bech32.decode(DAO_1).words)).toHaveLength(32);
    expect(isBzeAddress(DAO_1)).toBe(true);
    expect(isBzeAddress(DAO_1.toUpperCase())).toBe(true);
    expect(isBzeAddress(`${DAO_1.slice(0, -1)}6`)).toBe(false);
  });

  it('rejects other prefixes, bad checksums and wrong lengths', () => {
    const data = bech32.toWords(new Uint8Array(20).fill(1));
    expect(isBzeAddress(bech32.encode('cosmos', data))).toBe(false);
    expect(isBzeAddress(bech32.encode('cosmos', bech32.decode(DAO_1).words))).toBe(false);
    for (const length of [19, 21, 31, 33]) {
      const words = bech32.toWords(new Uint8Array(length).fill(1));
      expect(isBzeAddress(bech32.encode('bze', words))).toBe(false);
    }
    const bad = `${golden[0]?.address.slice(0, -1) ?? ''}q`;
    expect(isBzeAddress(bad)).toBe(false);
    expect(isBzeAddress('')).toBe(false);
    expect(isBzeAddress('not an address')).toBe(false);
  });
});

describe('shortAddress', () => {
  it('keeps the first 8 and last 6 characters', () => {
    expect(shortAddress(golden[0]?.address ?? '')).toBe('bze1r5v5…x0ts9g');
  });
});

describe('isKeyBzeAddress', () => {
  it('accepts the 20-byte addresses a phrase derives, and nothing else', () => {
    for (const g of golden) expect(isKeyBzeAddress(g.address)).toBe(true);
    // DAO #1, a 32-byte derived account: valid as a recipient, never as an own account.
    const dao = 'bze1fsv8555ywhurwvf60srv04656erguqs5z9e0x0a0x426kpnn445sgck0e5';
    expect(isBzeAddress(dao)).toBe(true);
    expect(isKeyBzeAddress(dao)).toBe(false);
    expect(isKeyBzeAddress(bech32.encode('cosmos', bech32.toWords(new Uint8Array(20))))).toBe(
      false,
    );
    expect(isKeyBzeAddress('not an address')).toBe(false);
  });
});
