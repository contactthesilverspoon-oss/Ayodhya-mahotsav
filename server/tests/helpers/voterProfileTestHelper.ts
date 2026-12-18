import type { AppEnv } from '../../src/config/env.js';
import { VoterProfile } from '../../src/models/VoterProfile.js';
import { encryptJsonPii, hmacSha256 } from '../../src/utils/crypto.js';
import { normalizeEmail } from '../../src/utils/sanitize.js';

export async function seedVoterProfileForTest(params: {
  env: AppEnv;
  sub: string;
  fullName: string;
  email: string;
  age?: number;
  residentialAddress?: string;
  phone?: string;
}) {
  const {
    env,
    sub,
    fullName,
    email,
    age = 26,
    residentialAddress = '14 Ram Path, Civil Lines, Ayodhya, Uttar Pradesh 224001',
    phone = '+919876543210',
  } = params;

  const googleSubHash = hmacSha256(env.voterIdentityHmacSecret, sub);
  const existing = await VoterProfile.findOne({ googleSubHash }).lean();
  if (existing) {
    return existing;
  }

  const verifiedEmail = normalizeEmail(email);
  const encryptedPii = encryptJsonPii(
    {
      fullName,
      verifiedEmail,
      age,
      residentialAddress,
      phone,
    },
    env.voterPiiEncryptionKey,
    googleSubHash
  );

  return VoterProfile.create({
    googleSubHash,
    emailHash: hmacSha256(env.voterIdentityHmacSecret, verifiedEmail),
    phoneHash: hmacSha256(env.voterIdentityHmacSecret, phone),
    encryptedPii,
    geoCountryCode: 'IN',
    geoDecision: 'allowed_in',
    anonymizerDecision: 'clear',
    geoCheckedAt: new Date(),
    ipHash: hmacSha256(env.ipHashSalt, '49.36.128.45'),
    submittedAt: new Date(),
  });
}
