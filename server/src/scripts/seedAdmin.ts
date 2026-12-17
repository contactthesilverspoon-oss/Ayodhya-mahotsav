import { connectDatabase, disconnectDatabase } from '../config/database.js';
import { loadEnv } from '../config/env.js';
import { Admin } from '../models/Admin.js';
import { getOrCreateEventConfig } from '../services/event.service.js';
import { hashPassword } from '../utils/crypto.js';
import { normalizeEmail } from '../utils/sanitize.js';

async function seed(): Promise<void> {
  const env = loadEnv();
  if (!env.mongodbUri) {
    throw new Error('MONGODB_URI is required to run seed:admin.');
  }

  const email = process.env.INITIAL_ADMIN_EMAIL?.trim();
  const password = process.env.INITIAL_ADMIN_PASSWORD?.trim();
  const name = process.env.INITIAL_ADMIN_NAME?.trim() || 'Event Owner';

  if (!email || !password || password.length < 12) {
    throw new Error(
      'Set INITIAL_ADMIN_EMAIL and INITIAL_ADMIN_PASSWORD (min 12 chars) in server/.env before running seed:admin.'
    );
  }

  await connectDatabase(env.mongodbUri, env.mongodbDbName);

  const normalizedEmail = normalizeEmail(email);
  const existing = await Admin.findOne({ email: normalizedEmail });

  if (existing) {
    console.info(`[seed] Admin already exists for ${normalizedEmail}`);
  } else {
    const passwordHash = await hashPassword(password);
    await Admin.create({
      email: normalizedEmail,
      name,
      passwordHash,
      role: 'admin',
      isActive: true,
    });
    console.info(`[seed] Created initial Admin account for ${normalizedEmail}`);
  }

  const eventConfig = await getOrCreateEventConfig(env);
  console.info(
    `[seed] EventConfiguration ready: ${eventConfig.eventName} (${eventConfig.startAt.toISOString()} -> ${eventConfig.endAt.toISOString()}, ${eventConfig.timezone})`
  );

  await disconnectDatabase();
}

seed().catch(async (err) => {
  console.error('[seed] Failed:', err instanceof Error ? err.message : err);
  await disconnectDatabase();
  process.exit(1);
});
