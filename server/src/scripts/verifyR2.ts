import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { loadEnv } from '../config/env.js';
import { S3CompatibleArchiveDriver } from '../services/archiveStorage.service.js';

function maskAccessKeyId(keyId: string): string {
  if (keyId.length <= 8) return '****';
  return `${keyId.slice(0, 4)}...${keyId.slice(-4)}`;
}

async function main(): Promise<void> {
  const env = loadEnv();

  const missing: string[] = [];
  if (!env.archiveStorageEndpoint) missing.push('ARCHIVE_STORAGE_ENDPOINT');
  if (!env.archiveStorageBucket) missing.push('ARCHIVE_STORAGE_BUCKET');
  if (!env.archiveStorageAccessKeyId) missing.push('ARCHIVE_STORAGE_ACCESS_KEY_ID');
  if (!env.archiveStorageSecretAccessKey) missing.push('ARCHIVE_STORAGE_SECRET_ACCESS_KEY');

  if (missing.length > 0) {
    console.error(
      `[r2-verify] BLOCKED: Missing required environment variables: ${missing.join(', ')}`
    );
    process.exitCode = 1;
    return;
  }

  const endpointUrl = new URL(env.archiveStorageEndpoint!);
  const driver = new S3CompatibleArchiveDriver({
    endpoint: env.archiveStorageEndpoint!,
    region: env.archiveStorageRegion,
    bucket: env.archiveStorageBucket!,
    accessKeyId: env.archiveStorageAccessKeyId!,
    secretAccessKey: env.archiveStorageSecretAccessKey!,
    keyPrefix: env.archiveStorageKeyPrefix,
  });

  const probeName = `_r2-verify-probe-${crypto.randomBytes(6).toString('hex')}.txt`;
  const tempPath = path.join(os.tmpdir(), probeName);
  const probePayload = `ayodhya-mahotsav-r2-probe:${new Date().toISOString()}:${crypto.randomBytes(8).toString('hex')}\n`;
  const localSha256 = crypto.createHash('sha256').update(probePayload, 'utf8').digest('hex');

  await fs.writeFile(tempPath, probePayload, 'utf8');

  let storedLocation: string | null = null;
  let cleanupStatus: 'deleted' | 'skipped-no-delete-permission' | 'not-needed' = 'not-needed';

  try {
    storedLocation = await driver.uploadFile({
      filename: probeName,
      filePath: tempPath,
      contentType: 'text/plain; charset=utf-8',
      sha256Hex: localSha256,
    });

    const remoteSha256 = await driver.computeStoredSha256(storedLocation);
    if (remoteSha256 !== localSha256) {
      throw new Error(
        `SHA-256 checksum mismatch after R2 read-back (expected=${localSha256}, actual=${remoteSha256})`
      );
    }

    const stream = await driver.openReadStream(storedLocation);
    const downloadedChunks: Buffer[] = [];
    for await (const chunk of stream) {
      downloadedChunks.push(chunk as Buffer);
    }
    const downloadedText = Buffer.concat(downloadedChunks).toString('utf8');
    if (downloadedText !== probePayload) {
      throw new Error('Downloaded R2 probe content did not match uploaded bytes.');
    }

    try {
      await driver.deleteObject(storedLocation);
      cleanupStatus = 'deleted';
    } catch {
      cleanupStatus = 'skipped-no-delete-permission';
    }

    console.log(
      JSON.stringify(
        {
          ok: true,
          mode: driver.mode,
          isDurable: driver.isDurable,
          endpointOrigin: endpointUrl.origin,
          region: env.archiveStorageRegion,
          bucket: env.archiveStorageBucket,
          keyPrefix: env.archiveStorageKeyPrefix,
          accessKeyId: maskAccessKeyId(env.archiveStorageAccessKeyId!),
          probeLocation: storedLocation,
          localSha256,
          remoteSha256,
          checksumMatched: true,
          downloadVerified: true,
          cleanupStatus,
        },
        null,
        2
      )
    );
  } finally {
    await fs.rm(tempPath, { force: true }).catch(() => undefined);
  }
}

main().catch((err) => {
  const message = err instanceof Error ? err.message : 'Unknown verification error';
  console.error(`[r2-verify] FAILED: ${message}`);
  process.exit(1);
});
