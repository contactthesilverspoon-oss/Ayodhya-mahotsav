import mongoose from 'mongoose';
import { z } from 'zod';
import type { AppEnv } from '../config/env.js';
import { isDuplicateKeyError } from '../config/transaction.js';
import { AppError } from '../middleware/errorHandler.js';
import { VoterIdentity } from '../models/VoterIdentity.js';
import {
  VoterProfile,
  type IVoterProfile,
  type VoterPiiPayload,
} from '../models/VoterProfile.js';
import {
  decryptJsonPii,
  encryptJsonPii,
  hmacSha256,
  normalizeIpAddress,
} from '../utils/crypto.js';
import { normalizeEmail, parseAndValidateIndianPhone } from '../utils/sanitize.js';
import { recordAuditLog } from './audit.service.js';
import type { VoterTokenPayload } from './auth.service.js';
import { assertVotingOpen } from './event.service.js';
import {
  createAnonymizerDetector,
  createGeoCountryVerifier,
  evaluateVoterLocationAndPrivacy,
  type AnonymizerDetector,
  type GeoCountryVerifier,
} from './geoLocation.service.js';

export interface DecryptedVoterProfile {
  id: string;
  googleSubHash: string;
  fullName: string;
  verifiedEmail: string;
  age: number;
  residentialAddress: string;
  phone: string;
  geoCountryCode: string | null;
  geoDecision: IVoterProfile['geoDecision'];
  anonymizerDecision: IVoterProfile['anonymizerDecision'];
  geoCheckedAt: Date | null;
  submittedAt: Date;
}

const strictAgeSchema = z.preprocess(
  (raw) => {
    if (typeof raw === 'number') {
      return raw;
    }
    if (typeof raw === 'string') {
      const trimmed = raw.trim();
      if (/^\d{1,3}$/.test(trimmed)) {
        return Number.parseInt(trimmed, 10);
      }
      return Number.NaN;
    }
    return Number.NaN;
  },
  z
    .number({
      message: 'Age must be a valid whole number.',
    })
    .int('Age must be a whole number without decimals.')
    .min(18, 'You must be at least 18 years old to cast a vote.')
    .max(120, 'Please enter a valid age between 18 and 120.')
);

export const voterProfileSubmissionSchema = z.object({
  fullName: z
    .string()
    .trim()
    .min(2, 'Full name must be at least 2 characters.')
    .max(120, 'Full name must not exceed 120 characters.')
    .refine((val) => /(?:[\p{L}].*){2}/u.test(val), {
      message: 'Full name must contain at least 2 letters.',
    }),
  email: z.string().trim().max(254).optional(),
  age: strictAgeSchema,
  residentialAddress: z
    .string()
    .trim()
    .min(10, 'Full residential address must be at least 10 characters.')
    .max(400, 'Residential address must not exceed 400 characters.')
    .refine((val) => /(?:[\p{L}\d].*){5}/u.test(val), {
      message: 'Please enter a complete residential address with street, city, or locality details.',
    }),
  phone: z
    .string()
    .trim()
    .min(10, 'Please enter a valid 10-digit Indian mobile number.')
    .max(20, 'Phone number must not exceed 20 characters.')
    .refine((val) => parseAndValidateIndianPhone(val) !== null, {
      message:
        'Please enter a valid 10-digit Indian mobile number starting with 6, 7, 8, or 9 (optional +91).',
    }),
});

export type VoterProfileSubmissionInput = z.infer<typeof voterProfileSubmissionSchema>;

export function decryptVoterProfileDoc(
  env: AppEnv,
  doc: Pick<
    IVoterProfile,
    | '_id'
    | 'googleSubHash'
    | 'encryptedPii'
    | 'geoCountryCode'
    | 'geoDecision'
    | 'anonymizerDecision'
    | 'geoCheckedAt'
    | 'submittedAt'
  >
): DecryptedVoterProfile {
  const pii = decryptJsonPii<VoterPiiPayload>(
    doc.encryptedPii,
    env.voterPiiEncryptionKey,
    doc.googleSubHash
  );

  return {
    id: (doc._id as mongoose.Types.ObjectId).toString(),
    googleSubHash: doc.googleSubHash,
    fullName: pii.fullName,
    verifiedEmail: pii.verifiedEmail,
    age: pii.age,
    residentialAddress: pii.residentialAddress,
    phone: pii.phone,
    geoCountryCode: doc.geoCountryCode ?? null,
    geoDecision: doc.geoDecision ?? null,
    anonymizerDecision: doc.anonymizerDecision ?? null,
    geoCheckedAt: doc.geoCheckedAt ?? null,
    submittedAt: doc.submittedAt,
  };
}

export async function getDecryptedVoterProfileBySub(
  env: AppEnv,
  googleSub: string
): Promise<DecryptedVoterProfile | null> {
  const googleSubHash = hmacSha256(env.voterIdentityHmacSecret, googleSub);
  const doc = await VoterProfile.findOne({ googleSubHash }).lean();
  if (!doc) {
    return null;
  }
  return decryptVoterProfileDoc(env, doc);
}

export async function submitVoterProfile(params: {
  env: AppEnv;
  voter: VoterTokenPayload;
  input: unknown;
  remoteIp: string;
  geoCountryVerifier?: GeoCountryVerifier | undefined;
  anonymizerDetector?: AnonymizerDetector | undefined;
  now?: Date;
}): Promise<DecryptedVoterProfile> {
  const {
    env,
    voter,
    input,
    remoteIp,
    geoCountryVerifier = createGeoCountryVerifier(env),
    anonymizerDetector = createAnonymizerDetector(env),
    now = new Date(),
  } = params;

  const normalizedIp = normalizeIpAddress(remoteIp);
  const ipHash = hmacSha256(env.ipHashSalt, normalizedIp);

  // 1. Ensure voting window is active and not paused/closed.
  await assertVotingOpen(env, now);

  // 2. Enforce India-only geo-restriction + anonymizer check BEFORE storing any profile.
  const geoEvaluation = await evaluateVoterLocationAndPrivacy({
    rawIp: normalizedIp,
    geoVerifier: geoCountryVerifier,
    anonymizerDetector,
    now,
  });

  if (!geoEvaluation.allowed) {
    const auditAction =
      geoEvaluation.errorCode === 'VOTING_LOCATION_UNVERIFIED'
        ? 'PROFILE_GEO_UNVERIFIED_BLOCKED'
        : geoEvaluation.errorCode === 'VOTING_ANONYMIZER_NOT_ALLOWED'
          ? 'PROFILE_ANONYMIZER_BLOCKED'
          : 'PROFILE_GEO_BLOCKED';

    await recordAuditLog({
      actorRole: 'voter',
      action: auditAction,
      targetType: 'VoterProfile',
      outcome: 'blocked',
      metadata: {
        geoCountryCode: geoEvaluation.geo.countryCode,
        geoDecision: geoEvaluation.geo.decision,
        anonymizerDecision: geoEvaluation.anonymizer.status,
      },
      ipHash,
    });

    throw new AppError(
      geoEvaluation.voterMessage,
      geoEvaluation.httpStatus,
      geoEvaluation.errorCode
    );
  }

  // 3. Validate all voter fields via Zod; never trust client-supplied email/identity.
  const parsed = voterProfileSubmissionSchema.parse(input);
  const verifiedEmail = normalizeEmail(voter.email);
  if (parsed.email !== undefined && normalizeEmail(parsed.email) !== verifiedEmail) {
    throw new AppError(
      'Verified Google email cannot be altered or replaced.',
      400,
      'VERIFIED_EMAIL_MISMATCH'
    );
  }

  const canonicalPhone = parseAndValidateIndianPhone(parsed.phone);
  if (!canonicalPhone) {
    throw new AppError(
      'Please enter a valid 10-digit Indian mobile number starting with 6, 7, 8, or 9.',
      400,
      'INVALID_PHONE_NUMBER'
    );
  }

  const googleSubHash = hmacSha256(env.voterIdentityHmacSecret, voter.sub);

  // 4. Reject if this verified Google identity already voted or already has a profile.
  const [alreadyVoted, existingProfile] = await Promise.all([
    VoterIdentity.exists({ googleSubHash }),
    VoterProfile.exists({ googleSubHash }),
  ]);

  if (alreadyVoted) {
    throw new AppError(
      'One vote per voter is allowed across the entire event.',
      409,
      'ALREADY_VOTED'
    );
  }

  if (existingProfile) {
    throw new AppError(
      'Voter information has already been submitted for this Google account.',
      409,
      'VOTER_PROFILE_ALREADY_EXISTS'
    );
  }

  const emailHash = hmacSha256(env.voterIdentityHmacSecret, verifiedEmail);
  const phoneHash = hmacSha256(env.voterIdentityHmacSecret, canonicalPhone);
  const piiPayload: VoterPiiPayload = {
    fullName: parsed.fullName,
    verifiedEmail,
    age: parsed.age,
    residentialAddress: parsed.residentialAddress,
    phone: canonicalPhone,
  };

  const encryptedPii = encryptJsonPii(
    piiPayload,
    env.voterPiiEncryptionKey,
    googleSubHash
  );

  try {
    const created = await VoterProfile.create({
      googleSubHash,
      emailHash,
      phoneHash,
      encryptedPii,
      geoCountryCode: geoEvaluation.geo.countryCode,
      geoDecision: geoEvaluation.geo.decision,
      anonymizerDecision: geoEvaluation.anonymizer.status,
      geoCheckedAt: geoEvaluation.geo.checkedAt,
      ipHash,
      submittedAt: now,
    });

    await recordAuditLog({
      actorRole: 'voter',
      action: 'VOTER_PROFILE_SUBMITTED',
      targetType: 'VoterProfile',
      targetId: created._id.toString(),
      outcome: 'success',
      metadata: {
        geoCountryCode: geoEvaluation.geo.countryCode,
        geoDecision: geoEvaluation.geo.decision,
        anonymizerDecision: geoEvaluation.anonymizer.status,
      },
      ipHash,
    });

    return decryptVoterProfileDoc(env, created);
  } catch (err) {
    if (isDuplicateKeyError(err)) {
      throw new AppError(
        'Voter information has already been submitted for this Google account.',
        409,
        'VOTER_PROFILE_ALREADY_EXISTS'
      );
    }
    throw err;
  }
}

export async function findMatchingProfileSubHashesBySearch(
  env: AppEnv,
  rawSearch: string
): Promise<string[]> {
  const needle = rawSearch.trim().toLowerCase();
  if (!needle) {
    return [];
  }

  const digitsOnly = needle.replace(/\D/g, '');
  const matchedHashes = new Set<string>();

  // Fast indexed match when exact canonical Indian phone or email is supplied
  const exactPhone = parseAndValidateIndianPhone(rawSearch);
  if (exactPhone) {
    const phoneHash = hmacSha256(env.voterIdentityHmacSecret, exactPhone);
    const exactDocs = await VoterProfile.find({ phoneHash })
      .select('googleSubHash')
      .lean();
    for (const doc of exactDocs) {
      matchedHashes.add(doc.googleSubHash);
    }
  }

  if (needle.includes('@')) {
    const emailHash = hmacSha256(env.voterIdentityHmacSecret, normalizeEmail(rawSearch));
    const exactEmailDocs = await VoterProfile.find({ emailHash })
      .select('googleSubHash')
      .lean();
    for (const doc of exactEmailDocs) {
      matchedHashes.add(doc.googleSubHash);
    }
  }

  // Encrypted PII stream scan for partial name, partial email, or partial phone substring matches
  const cursor = VoterProfile.find({})
    .select('googleSubHash encryptedPii')
    .lean()
    .cursor({ batchSize: 500 });

  for await (const doc of cursor) {
    if (matchedHashes.has(doc.googleSubHash)) {
      continue;
    }
    try {
      const pii = decryptJsonPii<VoterPiiPayload>(
        doc.encryptedPii,
        env.voterPiiEncryptionKey,
        doc.googleSubHash
      );
      const phoneDigits = pii.phone.replace(/\D/g, '');
      const matchesText =
        pii.fullName.toLowerCase().includes(needle) ||
        pii.verifiedEmail.toLowerCase().includes(needle) ||
        pii.phone.toLowerCase().includes(needle);
      const matchesDigits = digitsOnly.length >= 3 && phoneDigits.includes(digitsOnly);

      if (matchesText || matchesDigits) {
        matchedHashes.add(doc.googleSubHash);
      }
    } catch {
      // Skip malformed legacy/unreadable entry without crashing admin search
    }
  }

  return Array.from(matchedHashes);
}
