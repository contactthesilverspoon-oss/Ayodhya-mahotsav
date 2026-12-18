import dotenv from 'dotenv';
import { parseOriginsList, resolveGeoLite2CountryDbPath } from '../config/env.js';
import {
  ServerAnonymizerDetector,
  verifyGeoIpDatabaseIntegrity,
} from '../services/geoLocation.service.js';
import path from 'node:path';

async function main(): Promise<void> {
  dotenv.config({ quiet: true });

  const dbPath = resolveGeoLite2CountryDbPath(
    process.env.GEOLITE2_COUNTRY_DB_PATH
  );
  const anonymizerMmdbPathRaw = (process.env.ANONYMIZER_MMDB_PATH ?? '').trim();
  const anonymizerBlocklistRaw = (process.env.ANONYMIZER_BLOCKLIST_PATH ?? '').trim();

  const report = await verifyGeoIpDatabaseIntegrity({ dbPath });

  const detector = new ServerAnonymizerDetector({
    anonymizerMmdbPath: anonymizerMmdbPathRaw
      ? path.resolve(process.cwd(), anonymizerMmdbPathRaw)
      : undefined,
    anonymizerBlocklistPaths: anonymizerBlocklistRaw
      ? parseOriginsList(anonymizerBlocklistRaw).map((item) =>
          path.resolve(process.cwd(), item)
        )
      : [],
  });
  const anonymizerDetectionAvailable = await detector.isAvailable();

  console.log(
    JSON.stringify(
      {
        ...report,
        geoRestrictionEnabled: true,
        geoRestrictionCountry: 'IN',
        geoIpDatabaseAvailable: true,
        anonymizerDetectionAvailable,
      },
      null,
      2
    )
  );
}

main().catch((err) => {
  const message = err instanceof Error ? err.message : String(err);
  console.error(`[geoip-verify] FAILED: ${message}`);
  process.exit(1);
});
