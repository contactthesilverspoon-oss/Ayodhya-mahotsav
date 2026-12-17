import crypto from 'node:crypto';
import type { AppEnv } from '../config/env.js';
import { AppError } from '../middleware/errorHandler.js';

export interface CloudinaryUploadSignature {
  cloudName: string;
  apiKey: string;
  timestamp: number;
  folder: string;
  signature: string;
}

export function createCloudinaryUploadSignature(
  env: AppEnv
): CloudinaryUploadSignature {
  if (
    !env.cloudinaryConfigured ||
    !env.cloudinaryCloudName ||
    !env.cloudinaryApiKey ||
    !env.cloudinaryApiSecret
  ) {
    throw new AppError(
      'Cloudinary signed uploads are not configured on the server.',
      503,
      'CLOUDINARY_UNCONFIGURED'
    );
  }

  const timestamp = Math.floor(Date.now() / 1000);
  const folder = 'ayodhya-mahotsav/participants';

  // Cloudinary Upload API signature uses alphabetical parameter query + API secret.
  const stringToSign = `folder=${folder}&timestamp=${timestamp}${env.cloudinaryApiSecret}`;
  const signature = crypto.createHash('sha1').update(stringToSign).digest('hex');

  return {
    cloudName: env.cloudinaryCloudName,
    apiKey: env.cloudinaryApiKey,
    timestamp,
    folder,
    signature,
  };
}

export function assertValidProfilePhotoUrl(url: string, env: AppEnv): void {
  let parsed: URL;
  try {
    parsed = new URL(url.trim());
  } catch {
    throw new AppError('Invalid profile photograph URL.', 400, 'INVALID_PHOTO_URL');
  }

  if (parsed.protocol !== 'https:') {
    throw new AppError(
      'Profile photograph URL must use HTTPS.',
      400,
      'INVALID_PHOTO_URL'
    );
  }

  if (env.cloudinaryConfigured && env.cloudinaryCloudName) {
    const expectedPrefix = `https://res.cloudinary.com/${env.cloudinaryCloudName}/`;
    if (!url.trim().startsWith(expectedPrefix)) {
      throw new AppError(
        'Profile photograph must be uploaded via the authorized Cloudinary upload endpoint.',
        400,
        'UNTRUSTED_PHOTO_ORIGIN'
      );
    }
  }
}
