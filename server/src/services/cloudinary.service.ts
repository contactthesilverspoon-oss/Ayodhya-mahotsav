import crypto from 'node:crypto';
import type { AppEnv } from '../config/env.js';
import { AppError } from '../middleware/errorHandler.js';

export interface CloudinaryUploadSignature {
  cloudName: string;
  apiKey: string;
  timestamp: number;
  folder: string;
  allowedFormats: string;
  signature: string;
}

const ALLOWED_IMAGE_FORMATS = 'jpg,jpeg,png,webp';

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
  const stringToSign = `allowed_formats=${ALLOWED_IMAGE_FORMATS}&folder=${folder}&timestamp=${timestamp}${env.cloudinaryApiSecret}`;
  const signature = crypto.createHash('sha1').update(stringToSign).digest('hex');

  return {
    cloudName: env.cloudinaryCloudName,
    apiKey: env.cloudinaryApiKey,
    timestamp,
    folder,
    allowedFormats: ALLOWED_IMAGE_FORMATS,
    signature,
  };
}

export function assertValidProfilePhotoUrl(url: string, env: AppEnv): void {
  const trimmed = url.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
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

  const lowerPath = parsed.pathname.toLowerCase();
  if (
    lowerPath.includes('..') ||
    lowerPath.includes('/raw/upload/') ||
    lowerPath.includes('/video/upload/') ||
    lowerPath.includes('f_svg') ||
    /\.(svg|svgz|html|htm|js|mjs|pdf|php)(\?|$)/i.test(lowerPath)
  ) {
    throw new AppError(
      'Unsupported profile photograph file type or path.',
      400,
      'INVALID_PHOTO_URL'
    );
  }

  if (env.cloudinaryConfigured && env.cloudinaryCloudName) {
    const expectedPrefix = `https://res.cloudinary.com/${env.cloudinaryCloudName}/image/upload/`;
    if (!trimmed.startsWith(expectedPrefix)) {
      throw new AppError(
        'Profile photograph must be uploaded via the authorized Cloudinary upload endpoint.',
        400,
        'UNTRUSTED_PHOTO_ORIGIN'
      );
    }
  }
}
