import { deriveAccount } from '@beepocket/core';
import { describe, expect, it } from 'vitest';
import { newProfile, validProfile } from './profile';

const own = deriveAccount(`${'abandon '.repeat(23)}art`, 0).address;
// DAO #1: cosmos-sdk `address.Module("dao", uint64be(1))` in bech32, 32 bytes.
const DAO = 'bze1fsv8555ywhurwvf60srv04656erguqs5z9e0x0a0x426kpnn445sgck0e5';

describe('validProfile', () => {
  it('accepts own accounts with 20-byte addresses', () => {
    expect(validProfile(newProfile([{ index: 0, label: 'Main', address: own }]))).toBe(true);
  });

  it('rejects an own account holding a 32-byte address, which no phrase derives', () => {
    expect(validProfile(newProfile([{ index: 0, label: 'Main', address: DAO }]))).toBe(false);
  });
});
