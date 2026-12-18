import crypto from 'node:crypto';
import path from 'node:path';
import dotenv from 'dotenv';
import { z } from 'zod';

dotenv.config({ quiet: true });

const ephemeralDevSecrets = new Map<string, string>();

function getEphemeralDevSecret(name: string): string {
  const existing = ephemeralDevSecrets.get(name);
  if (existing) {
    return existing;
  }
  const generated = crypto.randomBytes(32).toString('hex');
  ephemeralDevSecrets.set(name, generated);
  return generated;
}

const optionalNonEmptyString = z
  .string()
  .trim()
  .optional()
  .transform((val) => (val && val.length > 0 ? val : undefined));

const SECRET_KEYS = [
  'STAFF_JWT_SECRET',
  'VOTER_JWT_SECRET',
  'COOKIE_SECRET',
  'CSRF_SECRET',
  'VOTER_IDENTITY_HMAC_SECRET',
  'ACCESS_CODE_HMAC_SECRET',
  'DEVICE_HMAC_SECRET',
  'IP_HASH_SALT',
] as const;

const HEX_64_KEY_PATTERN = /^[0-9a-fA-F]{64}$/;

const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().min(1).max(65535).default(5000),
    CLIENT_ORIGIN: z.string().trim().default('http://localhost:5173'),
    TRUST_PROXY: z.coerce.number().int().min(0).max(10).default(1),
    MONGODB_URI: optionalNonEmptyString,
    MONGODB_DB_NAME: z.string().trim().min(1).default('ayodhya_mahotsav'),

    STAFF_JWT_SECRET: optionalNonEmptyString,
    VOTER_JWT_SECRET: optionalNonEmptyString,
    COOKIE_SECRET: optionalNonEmptyString,
    CSRF_SECRET: optionalNonEmptyString,
    VOTER_IDENTITY_HMAC_SECRET: optionalNonEmptyString,
    ACCESS_CODE_HMAC_SECRET: optionalNonEmptyString,
    DEVICE_HMAC_SECRET: optionalNonEmptyString,
    IP_HASH_SALT: optionalNonEmptyString,
    VOTER_PII_ENCRYPTION_KEY: optionalNonEmptyString,

    GOOGLE_CLIENT_ID: optionalNonEmptyString,
    GOOGLE_CLIENT_SECRET: optionalNonEmptyString,
    GOOGLE_CALLBACK_URL: optionalNonEmptyString,

    CLOUDINARY_CLOUD_NAME: optionalNonEmptyString,
    CLOUDINARY_API_KEY: optionalNonEmptyString,
    CLOUDINARY_API_SECRET: optionalNonEmptyString,
    TURNSTILE_SECRET_KEY: optionalNonEmptyString,
    NETLIFY_PROXY_SECRET: optionalNonEmptyString,

    ARCHIVE_STORAGE_ENDPOINT: optionalNonEmptyString,
    ARCHIVE_STORAGE_REGION: z.string().trim().min(1).default('auto'),
    ARCHIVE_STORAGE_BUCKET: optionalNonEmptyString,
    ARCHIVE_STORAGE_ACCESS_KEY_ID: optionalNonEmptyString,
    ARCHIVE_STORAGE_SECRET_ACCESS_KEY: optionalNonEmptyString,
    ARCHIVE_STORAGE_KEY_PREFIX: z
      .string()
      .trim()
      .default('ayodhya-mahotsav/archives'),

    EVENT_NAME: z.string().trim().min(1).default('Ayodhya Mahotsav'),
    EVENT_START_ISO: z.string().trim().default('2026-12-18T00:00:00+05:30'),
    EVENT_END_ISO: z.string().trim().default('2027-01-06T23:59:59+05:30'),
    EVENT_TIMEZONE: z.string().trim().default('Asia/Kolkata'),

    RETENTION_DAYS_SECURITY_LOGS: z.coerce.number().int().min(1).max(365).default(90),

    IP_RISK_NORMAL_MAX: z.coerce.number().int().min(1).max(1000).default(3),
    IP_RISK_SUSPICIOUS_MAX: z.coerce.number().int().min(1).max(5000).default(7),
    IP_RISK_HIGH_MAX: z.coerce.number().int().min(1).max(10000).default(15),
    INSTALL_SWITCH_REVIEW_THRESHOLD: z.coerce.number().int().min(2).max(1000).default(3),
    IP_RISK_REVIEW_ON_SUSPICIOUS: z.enum(['true', 'false']).default('false'),

    GEOLITE2_COUNTRY_DB_PATH: optionalNonEmptyString,
    ANONYMIZER_MMDB_PATH: optionalNonEmptyString,
    ANONYMIZER_BLOCKLIST_PATH: optionalNonEmptyString,
    MAXMIND_ACCOUNT_ID: optionalNonEmptyString,
    MAXMIND_LICENSE_KEY: optionalNonEmptyString,
  })
  .superRefine((data, ctx) => {
    if (data.MONGODB_URI && !/^mongodb(\+srv)?:\/\//.test(data.MONGODB_URI)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['MONGODB_URI'],
        message: 'MONGODB_URI must start with mongodb:// or mongodb+srv://',
      });
    }

    if (data.NODE_ENV === 'production' && !data.MONGODB_URI) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['MONGODB_URI'],
        message: 'MONGODB_URI is required when NODE_ENV is production',
      });
    }

    if (data.NODE_ENV === 'production') {
      if (!data.VOTER_PII_ENCRYPTION_KEY) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['VOTER_PII_ENCRYPTION_KEY'],
          message:
            'VOTER_PII_ENCRYPTION_KEY is required in production and must be a valid 64-character hexadecimal key (32 bytes)',
        });
      } else if (!HEX_64_KEY_PATTERN.test(data.VOTER_PII_ENCRYPTION_KEY)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['VOTER_PII_ENCRYPTION_KEY'],
          message:
            'VOTER_PII_ENCRYPTION_KEY must be a valid 64-character hexadecimal key (32 bytes)',
        });
      } else if (new Set(data.VOTER_PII_ENCRYPTION_KEY.toLowerCase()).size < 8) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['VOTER_PII_ENCRYPTION_KEY'],
          message:
            'VOTER_PII_ENCRYPTION_KEY must have sufficient entropy and must not be a repeated-character placeholder',
        });
      }
    } else if (data.VOTER_PII_ENCRYPTION_KEY) {
      if (!HEX_64_KEY_PATTERN.test(data.VOTER_PII_ENCRYPTION_KEY)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['VOTER_PII_ENCRYPTION_KEY'],
          message:
            'VOTER_PII_ENCRYPTION_KEY, when provided, must be a valid 64-character hexadecimal key (32 bytes)',
        });
      }
    }

    for (const key of SECRET_KEYS) {
      const val = data[key];
      if (data.NODE_ENV === 'production') {
        if (!val || val.length < 32) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: [key],
            message: `${key} is required in production and must be at least 32 characters`,
          });
        }
      } else if (val && val.length < 16) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [key],
          message: `${key}, when provided, must be at least 16 characters`,
        });
      }
    }

    const startDate = new Date(data.EVENT_START_ISO);
    const endDate = new Date(data.EVENT_END_ISO);
    if (Number.isNaN(startDate.getTime()) || Number.isNaN(endDate.getTime())) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['EVENT_START_ISO'],
        message: 'EVENT_START_ISO and EVENT_END_ISO must be valid ISO-8601 timestamps',
      });
    } else if (endDate.getTime() <= startDate.getTime()) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['EVENT_END_ISO'],
        message: 'EVENT_END_ISO must be after EVENT_START_ISO',
      });
    }

    const origins = parseOriginsList(data.CLIENT_ORIGIN);
    if (origins.length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['CLIENT_ORIGIN'],
        message: 'CLIENT_ORIGIN must contain at least one valid origin',
      });
    }

    for (const origin of origins) {
      if (origin === '*' && data.NODE_ENV === 'production') {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['CLIENT_ORIGIN'],
          message: 'Wildcard (*) origin is forbidden in production',
        });
        continue;
      }

      if (origin !== '*') {
        try {
          const parsed = new URL(origin);
          if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
            throw new Error('Invalid protocol');
          }
        } catch {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['CLIENT_ORIGIN'],
            message: `Invalid CORS origin URL: ${origin}`,
          });
        }
      }
    }

    if (data.IP_RISK_NORMAL_MAX > data.IP_RISK_SUSPICIOUS_MAX) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['IP_RISK_NORMAL_MAX'],
        message: 'IP_RISK_NORMAL_MAX must be <= IP_RISK_SUSPICIOUS_MAX',
      });
    }
    if (data.IP_RISK_SUSPICIOUS_MAX > data.IP_RISK_HIGH_MAX) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['IP_RISK_SUSPICIOUS_MAX'],
        message: 'IP_RISK_SUSPICIOUS_MAX must be <= IP_RISK_HIGH_MAX',
      });
    }
  });

export interface AppEnv {
  nodeEnv: 'development' | 'test' | 'production';
  isProduction: boolean;
  port: number;
  allowedOrigins: string[];
  trustProxy: number;
  mongodbUri: string | undefined;
  mongodbDbName: string;

  staffJwtSecret: string;
  voterJwtSecret: string;
  cookieSecret: string;
  csrfSecret: string;
  voterIdentityHmacSecret: string;
  accessCodeHmacSecret: string;
  deviceHmacSecret: string;
  ipHashSalt: string;
  voterPiiEncryptionKey: string;

  googleClientId: string | undefined;
  googleClientSecret: string | undefined;
  googleCallbackUrl: string | undefined;
  googleOAuthConfigured: boolean;

  cloudinaryCloudName: string | undefined;
  cloudinaryApiKey: string | undefined;
  cloudinaryApiSecret: string | undefined;
  cloudinaryConfigured: boolean;
  turnstileSecretKey: string | undefined;
  turnstileConfigured: boolean;
  netlifyProxySecret: string | undefined;

  archiveStorageEndpoint: string | undefined;
  archiveStorageRegion: string;
  archiveStorageBucket: string | undefined;
  archiveStorageAccessKeyId: string | undefined;
  archiveStorageSecretAccessKey: string | undefined;
  archiveStorageKeyPrefix: string;
  archiveStorageConfigured: boolean;

  eventDefaults: {
    eventName: string;
    startAt: Date;
    endAt: Date;
    timezone: string;
  };
  retentionDaysSecurityLogs: number;
  fraudThresholds: {
    ipRiskNormalMax: number;
    ipRiskSuspiciousMax: number;
    ipRiskHighMax: number;
    installSwitchReviewThreshold: number;
    reviewOnSuspicious: boolean;
  };
  geoRestriction: {
    allowedCountryCode: 'IN';
    countryDbPath: string;
    anonymizerMmdbPath: string | undefined;
    anonymizerBlocklistPaths: string[];
    maxmindAccountId: string | undefined;
    maxmindLicenseKey: string | undefined;
  };
}

export function parseOriginsList(rawOrigins: string): string[] {
  return rawOrigins
    .split(',')
    .map((origin) => origin.trim().replace(/\/+$/, ''))
    .filter((origin) => origin.length > 0);
}

export function resolveGeoLite2CountryDbPath(rawPath?: string): string {
  const candidate = (rawPath ?? '').trim();
  return path.resolve(
    process.cwd(),
    candidate.length > 0 ? candidate : 'data/GeoLite2-Country.mmdb'
  );
}

export function parseEnv(rawEnv: Record<string, string | undefined>): AppEnv {
  const parsed = envSchema.safeParse(rawEnv);

  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `${issue.path.join('.') || 'env'}: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid server environment configuration: ${details}`);
  }

  const data = parsed.data;

  const accessCodeHmacSecret =
    data.ACCESS_CODE_HMAC_SECRET ?? getEphemeralDevSecret('ACCESS_CODE_HMAC_SECRET');
  const deviceHmacSecret =
    data.DEVICE_HMAC_SECRET ?? getEphemeralDevSecret('DEVICE_HMAC_SECRET');
  const ipHashSalt = data.IP_HASH_SALT ?? getEphemeralDevSecret('IP_HASH_SALT');
  const voterIdentityHmacSecret =
    data.VOTER_IDENTITY_HMAC_SECRET ??
    getEphemeralDevSecret('VOTER_IDENTITY_HMAC_SECRET');
  const cookieSecret =
    data.COOKIE_SECRET ?? getEphemeralDevSecret('COOKIE_SECRET');
  let voterPiiEncryptionKey: string;
  if (data.NODE_ENV === 'production') {
    if (!data.VOTER_PII_ENCRYPTION_KEY) {
      throw new Error(
        'Invalid server environment configuration: VOTER_PII_ENCRYPTION_KEY is required in production'
      );
    }
    voterPiiEncryptionKey = data.VOTER_PII_ENCRYPTION_KEY;
  } else {
    // Only non-production environments fall back to an ephemeral/derived dev key when omitted.
    voterPiiEncryptionKey =
      data.VOTER_PII_ENCRYPTION_KEY ??
      crypto
        .createHmac('sha256', voterIdentityHmacSecret)
        .update(`voter-pii-encryption-v1:${cookieSecret}`, 'utf8')
        .digest('hex');
  }

  return {
    nodeEnv: data.NODE_ENV,
    isProduction: data.NODE_ENV === 'production',
    port: data.PORT,
    allowedOrigins: parseOriginsList(data.CLIENT_ORIGIN),
    trustProxy: data.TRUST_PROXY,
    mongodbUri: data.MONGODB_URI,
    mongodbDbName: data.MONGODB_DB_NAME,

    staffJwtSecret: data.STAFF_JWT_SECRET ?? getEphemeralDevSecret('STAFF_JWT_SECRET'),
    voterJwtSecret: data.VOTER_JWT_SECRET ?? getEphemeralDevSecret('VOTER_JWT_SECRET'),
    cookieSecret,
    csrfSecret: data.CSRF_SECRET ?? getEphemeralDevSecret('CSRF_SECRET'),
    voterIdentityHmacSecret,
    accessCodeHmacSecret,
    deviceHmacSecret,
    ipHashSalt,
    voterPiiEncryptionKey,

    googleClientId: data.GOOGLE_CLIENT_ID,
    googleClientSecret: data.GOOGLE_CLIENT_SECRET,
    googleCallbackUrl: data.GOOGLE_CALLBACK_URL,
    googleOAuthConfigured: Boolean(data.GOOGLE_CLIENT_ID),

    cloudinaryCloudName: data.CLOUDINARY_CLOUD_NAME,
    cloudinaryApiKey: data.CLOUDINARY_API_KEY,
    cloudinaryApiSecret: data.CLOUDINARY_API_SECRET,
    cloudinaryConfigured: Boolean(
      data.CLOUDINARY_CLOUD_NAME && data.CLOUDINARY_API_KEY && data.CLOUDINARY_API_SECRET
    ),
    turnstileSecretKey: data.TURNSTILE_SECRET_KEY,
    turnstileConfigured: Boolean(data.TURNSTILE_SECRET_KEY),
    netlifyProxySecret: data.NETLIFY_PROXY_SECRET,

    archiveStorageEndpoint: data.ARCHIVE_STORAGE_ENDPOINT,
    archiveStorageRegion: data.ARCHIVE_STORAGE_REGION,
    archiveStorageBucket: data.ARCHIVE_STORAGE_BUCKET,
    archiveStorageAccessKeyId: data.ARCHIVE_STORAGE_ACCESS_KEY_ID,
    archiveStorageSecretAccessKey: data.ARCHIVE_STORAGE_SECRET_ACCESS_KEY,
    archiveStorageKeyPrefix: data.ARCHIVE_STORAGE_KEY_PREFIX,
    archiveStorageConfigured: Boolean(
      data.ARCHIVE_STORAGE_ENDPOINT &&
        data.ARCHIVE_STORAGE_BUCKET &&
        data.ARCHIVE_STORAGE_ACCESS_KEY_ID &&
        data.ARCHIVE_STORAGE_SECRET_ACCESS_KEY
    ),

    eventDefaults: {
      eventName: data.EVENT_NAME,
      startAt: new Date(data.EVENT_START_ISO),
      endAt: new Date(data.EVENT_END_ISO),
      timezone: data.EVENT_TIMEZONE,
    },
    retentionDaysSecurityLogs: data.RETENTION_DAYS_SECURITY_LOGS,
    fraudThresholds: {
      ipRiskNormalMax: data.IP_RISK_NORMAL_MAX,
      ipRiskSuspiciousMax: data.IP_RISK_SUSPICIOUS_MAX,
      ipRiskHighMax: data.IP_RISK_HIGH_MAX,
      installSwitchReviewThreshold: data.INSTALL_SWITCH_REVIEW_THRESHOLD,
      reviewOnSuspicious: data.IP_RISK_REVIEW_ON_SUSPICIOUS === 'true',
    },
    geoRestriction: {
      allowedCountryCode: 'IN',
      countryDbPath: resolveGeoLite2CountryDbPath(data.GEOLITE2_COUNTRY_DB_PATH),
      anonymizerMmdbPath: data.ANONYMIZER_MMDB_PATH
        ? path.resolve(process.cwd(), data.ANONYMIZER_MMDB_PATH)
        : undefined,
      anonymizerBlocklistPaths: data.ANONYMIZER_BLOCKLIST_PATH
        ? parseOriginsList(data.ANONYMIZER_BLOCKLIST_PATH).map((item) =>
            path.resolve(process.cwd(), item)
          )
        : [],
      maxmindAccountId: data.MAXMIND_ACCOUNT_ID,
      maxmindLicenseKey: data.MAXMIND_LICENSE_KEY,
    },
  };
}

export function loadEnv(): AppEnv {
  return parseEnv(process.env);
}
