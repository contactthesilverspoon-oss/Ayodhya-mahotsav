import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import type { Readable } from 'node:stream';
import type { AppEnv } from '../config/env.js';
import { AppError } from '../middleware/errorHandler.js';

export type ArchiveStorageMode = 'r2-s3' | 'local-ephemeral';

export interface ArchiveStorageDriver {
  readonly isDurable: boolean;
  readonly mode: ArchiveStorageMode;
  uploadFile(params: {
    filename: string;
    filePath: string;
    contentType: string;
    sha256Hex: string;
  }): Promise<string>;
  openReadStream(location: string): Promise<Readable>;
  computeStoredSha256(location: string): Promise<string>;
  deleteObject?(location: string): Promise<void>;
}

const ARCHIVE_ROOT_DIR = path.resolve(process.cwd(), 'exports_archive');
const EMPTY_SHA256 = crypto.createHash('sha256').update('').digest('hex');

function hmacSha256Raw(key: string | Buffer, data: string): Buffer {
  return crypto.createHmac('sha256', key).update(data, 'utf8').digest();
}

function sha256HexText(text: string): string {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

function encodeS3PathSegments(keyPath: string): string {
  return keyPath
    .split('/')
    .filter((seg) => seg.length > 0)
    .map((seg) => encodeURIComponent(seg))
    .join('/');
}

function buildSigV4Headers(params: {
  method: 'PUT' | 'GET' | 'DELETE';
  targetUrl: URL;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  payloadSha256: string;
}): Record<string, string> {
  const {
    method,
    targetUrl,
    region,
    accessKeyId,
    secretAccessKey,
    payloadSha256,
  } = params;

  const now = new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const dateStamp = amzDate.slice(0, 8);
  const host = targetUrl.host;
  const canonicalUri = targetUrl.pathname || '/';

  const canonicalHeaders =
    `host:${host}\n` +
    `x-amz-content-sha256:${payloadSha256}\n` +
    `x-amz-date:${amzDate}\n`;
  const signedHeaders = 'host;x-amz-content-sha256;x-amz-date';

  const canonicalRequest = [
    method,
    canonicalUri,
    '',
    canonicalHeaders,
    signedHeaders,
    payloadSha256,
  ].join('\n');

  const credentialScope = `${dateStamp}/${region}/s3/aws4_request`;
  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    credentialScope,
    sha256HexText(canonicalRequest),
  ].join('\n');

  const kDate = hmacSha256Raw(`AWS4${secretAccessKey}`, dateStamp);
  const kRegion = hmacSha256Raw(kDate, region);
  const kService = hmacSha256Raw(kRegion, 's3');
  const kSigning = hmacSha256Raw(kService, 'aws4_request');
  const signature = crypto
    .createHmac('sha256', kSigning)
    .update(stringToSign, 'utf8')
    .digest('hex');

  return {
    Host: host,
    'x-amz-date': amzDate,
    'x-amz-content-sha256': payloadSha256,
    Authorization: `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
  };
}

export class S3CompatibleArchiveDriver implements ArchiveStorageDriver {
  public readonly isDurable = true;
  public readonly mode: ArchiveStorageMode = 'r2-s3';

  private readonly endpointUrl: URL;
  private readonly region: string;
  private readonly bucket: string;
  private readonly accessKeyId: string;
  private readonly secretAccessKey: string;
  private readonly keyPrefix: string;

  constructor(config: {
    endpoint: string;
    region: string;
    bucket: string;
    accessKeyId: string;
    secretAccessKey: string;
    keyPrefix: string;
  }) {
    this.endpointUrl = new URL(config.endpoint.replace(/\/+$/, ''));
    this.region = config.region;
    this.bucket = config.bucket;
    this.accessKeyId = config.accessKeyId;
    this.secretAccessKey = config.secretAccessKey;
    this.keyPrefix = config.keyPrefix.replace(/^\/+|\/+$/g, '');
  }

  private buildObjectUrl(objectKey: string): URL {
    let basePath = this.endpointUrl.pathname.replace(/\/+$/, '');
    // If operator pasted Cloudflare R2's bucket-scoped S3 API URL (.../<bucket>), strip duplicate suffix.
    if (basePath === `/${this.bucket}`) {
      basePath = '';
    }
    const encodedPath = encodeS3PathSegments(`${this.bucket}/${objectKey}`);
    return new URL(`${basePath}/${encodedPath}`, this.endpointUrl.origin);
  }

  private extractKeyFromLocation(location: string): string {
    if (location.startsWith('s3://')) {
      return location.slice('s3://'.length);
    }
    throw new AppError(
      'Archive batch does not reference a valid remote object key.',
      400,
      'INVALID_ARCHIVE_LOCATION'
    );
  }

  public async uploadFile(params: {
    filename: string;
    filePath: string;
    contentType: string;
    sha256Hex: string;
  }): Promise<string> {
    const objectKey = this.keyPrefix
      ? `${this.keyPrefix}/${params.filename}`
      : params.filename;
    const targetUrl = this.buildObjectUrl(objectKey);
    const stat = await fsp.stat(params.filePath);

    const authHeaders = buildSigV4Headers({
      method: 'PUT',
      targetUrl,
      region: this.region,
      accessKeyId: this.accessKeyId,
      secretAccessKey: this.secretAccessKey,
      payloadSha256: params.sha256Hex,
    });

    const client = targetUrl.protocol === 'https:' ? https : http;

    await new Promise<void>((resolve, reject) => {
      const req = client.request(
        targetUrl,
        {
          method: 'PUT',
          headers: {
            ...authHeaders,
            'Content-Type': params.contentType,
            'Content-Length': String(stat.size),
          },
          timeout: 120_000,
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (chunk: Buffer) => chunks.push(chunk));
          res.on('end', () => {
            const statusCode = res.statusCode ?? 500;
            if (statusCode >= 200 && statusCode < 300) {
              resolve();
              return;
            }
            const errBody = Buffer.concat(chunks).toString('utf8').slice(0, 240);
            reject(
              new AppError(
                `Durable archive upload failed (HTTP ${statusCode}): ${errBody || 'Unknown storage error'}`,
                502,
                'ARCHIVE_UPLOAD_FAILED'
              )
            );
          });
        }
      );

      req.on('timeout', () => {
        req.destroy(
          new AppError(
            'Durable archive upload timed out.',
            504,
            'ARCHIVE_UPLOAD_TIMEOUT'
          )
        );
      });
      req.on('error', (err) => {
        reject(
          err instanceof AppError
            ? err
            : new AppError(
                `Durable archive upload error: ${err.message}`,
                502,
                'ARCHIVE_UPLOAD_FAILED'
              )
        );
      });

      const readStream = fs.createReadStream(params.filePath);
      readStream.on('error', (err) => req.destroy(err));
      readStream.pipe(req);
    });

    return `s3://${objectKey}`;
  }

  public async openReadStream(location: string): Promise<Readable> {
    const objectKey = this.extractKeyFromLocation(location);
    const targetUrl = this.buildObjectUrl(objectKey);

    const authHeaders = buildSigV4Headers({
      method: 'GET',
      targetUrl,
      region: this.region,
      accessKeyId: this.accessKeyId,
      secretAccessKey: this.secretAccessKey,
      payloadSha256: EMPTY_SHA256,
    });

    const client = targetUrl.protocol === 'https:' ? https : http;

    return new Promise<Readable>((resolve, reject) => {
      const req = client.request(
        targetUrl,
        {
          method: 'GET',
          headers: authHeaders,
          timeout: 120_000,
        },
        (res) => {
          const statusCode = res.statusCode ?? 500;
          if (statusCode >= 200 && statusCode < 300) {
            resolve(res);
            return;
          }
          res.resume();
          reject(
            new AppError(
              `Archived object could not be retrieved from durable storage (HTTP ${statusCode}).`,
              statusCode === 404 ? 404 : 502,
              statusCode === 404 ? 'ARCHIVE_MISSING' : 'ARCHIVE_RETRIEVAL_FAILED'
            )
          );
        }
      );

      req.on('timeout', () => {
        req.destroy(
          new AppError(
            'Archive download from durable storage timed out.',
            504,
            'ARCHIVE_RETRIEVAL_TIMEOUT'
          )
        );
      });
      req.on('error', (err) => {
        reject(
          err instanceof AppError
            ? err
            : new AppError(
                `Durable archive read error: ${err.message}`,
                502,
                'ARCHIVE_RETRIEVAL_FAILED'
              )
        );
      });
      req.end();
    });
  }

  public async computeStoredSha256(location: string): Promise<string> {
    const stream = await this.openReadStream(location);
    const hash = crypto.createHash('sha256');
    for await (const chunk of stream) {
      hash.update(chunk as Buffer);
    }
    return hash.digest('hex');
  }

  public async deleteObject(location: string): Promise<void> {
    const objectKey = this.extractKeyFromLocation(location);
    const targetUrl = this.buildObjectUrl(objectKey);

    const authHeaders = buildSigV4Headers({
      method: 'DELETE',
      targetUrl,
      region: this.region,
      accessKeyId: this.accessKeyId,
      secretAccessKey: this.secretAccessKey,
      payloadSha256: EMPTY_SHA256,
    });

    const client = targetUrl.protocol === 'https:' ? https : http;

    await new Promise<void>((resolve, reject) => {
      const req = client.request(
        targetUrl,
        {
          method: 'DELETE',
          headers: authHeaders,
          timeout: 30_000,
        },
        (res) => {
          res.resume();
          const statusCode = res.statusCode ?? 500;
          if ((statusCode >= 200 && statusCode < 300) || statusCode === 404) {
            resolve();
            return;
          }
          reject(
            new AppError(
              `Remote archive object deletion failed (HTTP ${statusCode}).`,
              statusCode === 403 ? 403 : 502,
              'ARCHIVE_DELETE_FAILED'
            )
          );
        }
      );

      req.on('timeout', () => {
        req.destroy(new AppError('Archive delete timed out.', 504, 'ARCHIVE_DELETE_TIMEOUT'));
      });
      req.on('error', (err) => reject(err));
      req.end();
    });
  }
}

export class LocalFallbackArchiveDriver implements ArchiveStorageDriver {
  public readonly isDurable = false;
  public readonly mode: ArchiveStorageMode = 'local-ephemeral';

  private resolveLocalPath(location: string): string {
    const stripped = location.startsWith('local://')
      ? location.slice('local://'.length)
      : location;
    const safeName = path.basename(stripped);
    return path.join(ARCHIVE_ROOT_DIR, safeName);
  }

  public async uploadFile(params: {
    filename: string;
    filePath: string;
    contentType: string;
    sha256Hex: string;
  }): Promise<string> {
    await fsp.mkdir(ARCHIVE_ROOT_DIR, { recursive: true });
    const safeName = path.basename(params.filename);
    const dest = path.join(ARCHIVE_ROOT_DIR, safeName);
    if (path.resolve(params.filePath) !== path.resolve(dest)) {
      await fsp.copyFile(params.filePath, dest);
    }
    return `local://${safeName}`;
  }

  public async openReadStream(location: string): Promise<Readable> {
    const fullPath = this.resolveLocalPath(location);
    if (!fs.existsSync(fullPath)) {
      throw new AppError(
        'Archived file is not present on local instance storage (ephemeral disk may have reset). Configure durable R2/S3 storage or re-run export.',
        404,
        'ARCHIVE_FILE_MISSING'
      );
    }
    return fs.createReadStream(fullPath);
  }

  public async computeStoredSha256(location: string): Promise<string> {
    const stream = await this.openReadStream(location);
    const hash = crypto.createHash('sha256');
    for await (const chunk of stream) {
      hash.update(chunk as Buffer);
    }
    return hash.digest('hex');
  }

  public async deleteObject(location: string): Promise<void> {
    const fullPath = this.resolveLocalPath(location);
    await fsp.rm(fullPath, { force: true });
  }
}

export function createArchiveStorageDriver(
  env: AppEnv,
  overrideDriver?: ArchiveStorageDriver
): ArchiveStorageDriver {
  if (overrideDriver) {
    return overrideDriver;
  }

  if (
    env.archiveStorageConfigured &&
    env.archiveStorageEndpoint &&
    env.archiveStorageBucket &&
    env.archiveStorageAccessKeyId &&
    env.archiveStorageSecretAccessKey
  ) {
    return new S3CompatibleArchiveDriver({
      endpoint: env.archiveStorageEndpoint,
      region: env.archiveStorageRegion,
      bucket: env.archiveStorageBucket,
      accessKeyId: env.archiveStorageAccessKeyId,
      secretAccessKey: env.archiveStorageSecretAccessKey,
      keyPrefix: env.archiveStorageKeyPrefix,
    });
  }

  return new LocalFallbackArchiveDriver();
}
