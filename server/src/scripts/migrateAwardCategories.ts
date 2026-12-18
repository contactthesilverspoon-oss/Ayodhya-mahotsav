import { connectDatabase, disconnectDatabase } from '../config/database.js';
import { loadEnv } from '../config/env.js';
import { migrateParticipantAwardCategories } from '../services/categoryMigration.service.js';

async function run(): Promise<void> {
  const dryRun = process.argv.includes('--dry-run');
  const env = loadEnv();

  if (!env.mongodbUri) {
    throw new Error('MONGODB_URI is required to migrate award categories.');
  }

  await connectDatabase(env.mongodbUri, env.mongodbDbName);
  try {
    const summary = await migrateParticipantAwardCategories({ dryRun });
    console.info(
      JSON.stringify(
        {
          ok: true,
          ...summary,
        },
        null,
        2
      )
    );
  } finally {
    await disconnectDatabase();
  }
}

run().catch((err) => {
  console.error(
    '[migrate:categories] Failed:',
    err instanceof Error ? err.message : err
  );
  process.exit(1);
});
