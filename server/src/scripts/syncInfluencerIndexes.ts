import mongoose from 'mongoose';
import {
  connectDatabase,
  disconnectDatabase,
  getDatabaseHealth,
} from '../config/database.js';
import { loadEnv } from '../config/env.js';
import { Influencer } from '../models/Influencer.js';

/**
 * Safely upgrades the `influencers.registrationCodeId_1` index from legacy non-partial unique
 * to a partial unique index `{ registrationCodeId: { $type: 'objectId' } }` so unlimited
 * direct participant registrations (where `registrationCodeId` is null) succeed while
 * preserving uniqueness for legacy code-based registrations. Modifies ZERO documents.
 */
async function main(): Promise<void> {
  const dryRun = process.argv.includes('--dry-run');
  const env = loadEnv();
  if (!env.mongodbUri) {
    throw new Error('MONGODB_URI is required.');
  }

  await connectDatabase(env.mongodbUri, env.mongodbDbName);
  try {
    if (getDatabaseHealth().status !== 'connected' || !mongoose.connection.db) {
      throw new Error('Could not connect to MongoDB Atlas.');
    }

    const col = mongoose.connection.db.collection('influencers');
    const existingIndexes = await col.indexes();
    const legacyCodeIdx = existingIndexes.find(
      (idx) => idx.name === 'registrationCodeId_1'
    );

    const needsUpgrade = Boolean(
      legacyCodeIdx &&
        (!legacyCodeIdx.partialFilterExpression ||
          !(
            typeof legacyCodeIdx.partialFilterExpression.registrationCodeId ===
              'object' &&
            legacyCodeIdx.partialFilterExpression.registrationCodeId !== null &&
            '$type' in
              (legacyCodeIdx.partialFilterExpression.registrationCodeId as Record<
                string,
                unknown
              >)
          ))
    );

    if (dryRun) {
      console.info(
        JSON.stringify(
          {
            ok: true,
            dryRun: true,
            database: mongoose.connection.db.databaseName,
            needsUpgrade,
            currentRegistrationCodeIndex: legacyCodeIdx ?? null,
          },
          null,
          2
        )
      );
      return;
    }

    if (needsUpgrade && legacyCodeIdx?.name) {
      await col.dropIndex(legacyCodeIdx.name);
      console.info('[index-sync] Dropped legacy non-partial registrationCodeId_1 index');
    }

    await Influencer.createIndexes();
    const updatedIndexes = await col.indexes();
    const finalIdx = updatedIndexes.find(
      (idx) => idx.name === 'registrationCodeId_1'
    );

    console.info(
      JSON.stringify(
        {
          ok: true,
          dryRun: false,
          database: mongoose.connection.db.databaseName,
          upgraded: needsUpgrade,
          finalRegistrationCodeIndex: finalIdx ?? null,
        },
        null,
        2
      )
    );
  } finally {
    await disconnectDatabase().catch(() => undefined);
  }
}

main().catch((err) => {
  const msg = err instanceof Error ? err.message : 'Index sync failed';
  console.error(`[index-sync] FAILED: ${msg}`);
  process.exit(1);
});
