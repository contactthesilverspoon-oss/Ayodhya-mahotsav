import fs from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import dotenv from 'dotenv';
import { Reader } from '@maxmind/geoip2-node';
import { resolveGeoLite2CountryDbPath } from '../config/env.js';
import { verifyGeoIpDatabaseIntegrity } from '../services/geoLocation.service.js';

const GEOLITE2_COUNTRY_DOWNLOAD_URL =
  'https://download.maxmind.com/geoip/databases/GeoLite2-Country/download?suffix=tar.gz';

function extractMmdbFromTar(tarBuffer: Buffer): Buffer | null {
  let offset = 0;
  while (offset + 512 <= tarBuffer.length) {
    const header = tarBuffer.subarray(offset, offset + 512);
    if (header.every((byte) => byte === 0)) {
      break;
    }

    const nameRaw = header.subarray(0, 100).toString('utf8').replace(/\0.*$/, '');
    const prefixRaw = header.subarray(345, 500).toString('utf8').replace(/\0.*$/, '');
    const fullName = prefixRaw ? `${prefixRaw}/${nameRaw}` : nameRaw;
    const sizeOctal = header.subarray(124, 136).toString('utf8').replace(/\0.*$/, '').trim();
    const fileSize = sizeOctal ? Number.parseInt(sizeOctal, 8) : 0;
    const typeFlag = header.subarray(156, 157).toString('utf8');

    const dataStart = offset + 512;
    const dataEnd = dataStart + fileSize;

    if (
      (typeFlag === '0' || typeFlag === '\0' || typeFlag === '') &&
      fullName.endsWith('.mmdb') &&
      fileSize > 0 &&
      dataEnd <= tarBuffer.length
    ) {
      return tarBuffer.subarray(dataStart, dataEnd);
    }

    const paddedSize = Math.ceil(fileSize / 512) * 512;
    offset = dataStart + paddedSize;
  }

  return null;
}

async function main(): Promise<void> {
  dotenv.config({ quiet: true });

  const ifConfigured = process.argv.includes('--if-configured');
  const accountId = (process.env.MAXMIND_ACCOUNT_ID ?? '').trim();
  const licenseKey = (process.env.MAXMIND_LICENSE_KEY ?? '').trim();
  const targetPath = resolveGeoLite2CountryDbPath(
    process.env.GEOLITE2_COUNTRY_DB_PATH
  );

  if (!accountId || !licenseKey) {
    if (ifConfigured) {
      console.log(
        '[geoip] MAXMIND_ACCOUNT_ID / MAXMIND_LICENSE_KEY not set; skipping automatic GeoLite2-Country download.'
      );
      return;
    }
    throw new Error(
      'MAXMIND_ACCOUNT_ID and MAXMIND_LICENSE_KEY are required to download GeoLite2-Country.mmdb.'
    );
  }

  const authHeader = `Basic ${Buffer.from(`${accountId}:${licenseKey}`, 'utf8').toString('base64')}`;

  console.log('[geoip] Downloading GeoLite2-Country archive from MaxMind...');
  const response = await fetch(GEOLITE2_COUNTRY_DOWNLOAD_URL, {
    headers: {
      Authorization: authHeader,
      'User-Agent': 'ayodhya-mahotsav-geoip-updater/1.0',
    },
    redirect: 'follow',
  });

  if (!response.ok) {
    throw new Error(`MaxMind download failed with HTTP ${response.status}.`);
  }

  const archiveArrayBuffer = await response.arrayBuffer();
  const gzippedBuffer = Buffer.from(archiveArrayBuffer);
  const tarBuffer = zlib.gunzipSync(gzippedBuffer);
  const mmdbBuffer = extractMmdbFromTar(tarBuffer);

  if (!mmdbBuffer || mmdbBuffer.length === 0) {
    throw new Error('Downloaded MaxMind archive did not contain a .mmdb database file.');
  }

  // Validate MMDB readability & Country schema before moving into active path
  const bufferReader = Reader.openBuffer(mmdbBuffer);
  bufferReader.country('8.8.8.8');

  const targetDir = path.dirname(targetPath);
  await fs.mkdir(targetDir, { recursive: true });
  const tempPath = `${targetPath}.tmp-${process.pid}`;
  await fs.writeFile(tempPath, mmdbBuffer);
  await fs.rename(tempPath, targetPath);

  const verification = await verifyGeoIpDatabaseIntegrity({ dbPath: targetPath });

  console.log(
    JSON.stringify({
      ok: true,
      event: 'GEOIP_DATABASE_UPDATED',
      fileSizeBytes: verification.fileSizeBytes,
      inIpv4Decision: verification.inIpv4Decision,
      inIpv6Decision: verification.inIpv6Decision,
      foreignCountryCode: verification.foreignCountryCode,
      foreignDecision: verification.foreignDecision,
      privateIpDecision: verification.privateIpDecision,
    })
  );
}

main().catch((err) => {
  const message = err instanceof Error ? err.message : String(err);
  console.error(`[geoip] Failed to update GeoLite2-Country database: ${message}`);
  process.exit(1);
});
