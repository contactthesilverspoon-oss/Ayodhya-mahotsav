import crypto from 'node:crypto';
import type { AddressInfo } from 'node:net';
import mongoose from 'mongoose';
import { createApp } from '../app.js';
import {
  connectDatabase,
  disconnectDatabase,
  getDatabaseHealth,
} from '../config/database.js';
import { loadEnv } from '../config/env.js';
import { isDuplicateKeyError, runInTransaction } from '../config/transaction.js';
import {
  Admin,
  AuditLog,
  DeviceRiskRecord,
  EventConfiguration,
  ExportBatch,
  Influencer,
  Mediator,
  RegistrationAccessCode,
  Vote,
  VoterIdentity,
} from '../models/index.js';
import { hmacSha256 } from '../utils/crypto.js';

function sanitizeErrorMessage(err: unknown): string {
  const raw = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
  // Strip any accidental URI/credential substrings before printing.
  return raw.replace(/mongodb(\+srv)?:\/\/[^\s'"]+/gi, '[REDACTED_MONGODB_URI]');
}

function hasUniqueIndexOnField(
  indexes: Array<{ key?: Record<string, unknown>; unique?: boolean }>,
  field: string
): boolean {
  return indexes.some(
    (idx) =>
      idx.unique === true &&
      idx.key !== undefined &&
      Object.keys(idx.key).length === 1 &&
      idx.key[field] === 1
  );
}

async function verifyAtlas(): Promise<void> {
  const env = loadEnv();

  if (!env.mongodbUri) {
    console.error(
      '[atlas-verify] ERROR: MONGODB_URI is not configured in server/.env or process environment. Cannot connect to MongoDB Atlas.'
    );
    process.exitCode = 1;
    return;
  }

  const health = await connectDatabase(env.mongodbUri, env.mongodbDbName);
  if (health.status !== 'connected' || mongoose.connection.readyState !== 1) {
    console.error(
      `[atlas-verify] ERROR: Failed to connect to MongoDB Atlas (status=${health.status}, readyState=${health.readyState}).`
    );
    process.exitCode = 1;
    return;
  }

  const db = mongoose.connection.db;
  if (!db) {
    console.error('[atlas-verify] ERROR: Mongoose connected without active db handle.');
    process.exitCode = 1;
    return;
  }

  const runId = crypto.randomUUID();
  const tempCodeId = new mongoose.Types.ObjectId();
  const tempInfluencerId = new mongoose.Types.ObjectId();
  const tempVoterIdentityId = new mongoose.Types.ObjectId();
  const tempVoteId = new mongoose.Types.ObjectId();
  let httpServer: ReturnType<ReturnType<typeof createApp>['listen']> | null = null;

  try {
    // 1. Verify ping, database name, and replica set support.
    await db.admin().command({ ping: 1 });
    const hello = await db.admin().command({ hello: 1 });
    const replicaSetName = typeof hello.setName === 'string' ? hello.setName : null;

    console.info(`[atlas-verify] Connected to MongoDB Atlas`);
    console.info(`[atlas-verify] Selected database: ${mongoose.connection.name}`);
    console.info(
      `[atlas-verify] Replica set active: ${Boolean(replicaSetName)} (${replicaSetName ? 'replica-set' : 'standalone'})`
    );

    if (!replicaSetName) {
      throw new Error(
        'Connected cluster does not report a replica set (setName missing); ACID multi-document transactions require a replica set.'
      );
    }

    // 2. Non-destructively initialize collections & verify indexes for all 10 models.
    const models = [
      { name: 'Admin', model: Admin },
      { name: 'Mediator', model: Mediator },
      { name: 'Influencer', model: Influencer },
      { name: 'RegistrationAccessCode', model: RegistrationAccessCode },
      { name: 'Vote', model: Vote },
      { name: 'VoterIdentity', model: VoterIdentity },
      { name: 'DeviceRiskRecord', model: DeviceRiskRecord },
      { name: 'EventConfiguration', model: EventConfiguration },
      { name: 'AuditLog', model: AuditLog },
      { name: 'ExportBatch', model: ExportBatch },
    ];

    for (const entry of models) {
      await entry.model.init();
    }

    const [voterIdIndexes, voteIndexes, codeIndexes] = await Promise.all([
      VoterIdentity.collection.indexes(),
      Vote.collection.indexes(),
      RegistrationAccessCode.collection.indexes(),
    ]);

    const uniqueChecks = {
      'VoterIdentity.googleSubHash': hasUniqueIndexOnField(voterIdIndexes, 'googleSubHash'),
      'Vote.googleSubHash': hasUniqueIndexOnField(voteIndexes, 'googleSubHash'),
      'Vote.voterIdentityId': hasUniqueIndexOnField(voteIndexes, 'voterIdentityId'),
      'RegistrationAccessCode.codeHash': hasUniqueIndexOnField(codeIndexes, 'codeHash'),
    };

    console.info(`[atlas-verify] Initialized all 10 Stage 2 collections & indexes.`);
    console.info(`[atlas-verify] Unique index checks: ${JSON.stringify(uniqueChecks)}`);

    for (const [label, ok] of Object.entries(uniqueChecks)) {
      if (!ok) {
        throw new Error(`Required unique index missing: ${label}`);
      }
    }

    // 3. Transaction & unique-constraint live integration test with isolated temp records.
    const tempCodeHash = hmacSha256(env.accessCodeHmacSecret, `VERIFY-${runId}`);
    const tempSubHash = hmacSha256(env.voterIdentityHmacSecret, `verify-sub-${runId}`);
    const tempEmailHash = hmacSha256(env.voterIdentityHmacSecret, `verify-${runId}@example.test`);
    const now = new Date();

    await runInTransaction(async (session) => {
      await RegistrationAccessCode.create(
        [
          {
            _id: tempCodeId,
            label: `__atlas_verify_${runId}`,
            codeHash: tempCodeHash,
            codeLast4: 'TEST',
            status: 'redeemed',
            issuedById: new mongoose.Types.ObjectId(),
            issuedByRole: 'admin',
            expiresAt: new Date(now.getTime() + 60_000),
            redeemedAt: now,
            redeemedByInfluencerId: tempInfluencerId,
          },
        ],
        { session }
      );

      await Influencer.create(
        [
          {
            _id: tempInfluencerId,
            fullName: 'Atlas Verify Temp Record',
            slug: `atlas-verify-${runId}`,
            profilePhotoUrl: 'https://res.cloudinary.com/demo/image/upload/sample.jpg',
            instagramUrl: 'https://www.instagram.com/atlas_verify_temp',
            email: `verify-${runId}@example.test`,
            phone: '+910000000000',
            registrationCodeId: tempCodeId,
            approvalStatus: 'pending',
            isActive: false,
            publicLinkActive: false,
            voteCount: 0,
          },
        ],
        { session }
      );

      await VoterIdentity.create(
        [
          {
            _id: tempVoterIdentityId,
            googleSubHash: tempSubHash,
            emailHash: tempEmailHash,
            hasVoted: true,
            votedAt: now,
            voteId: tempVoteId,
            deviceRiskScore: 0,
          },
        ],
        { session }
      );

      await Vote.create(
        [
          {
            _id: tempVoteId,
            voterIdentityId: tempVoterIdentityId,
            googleSubHash: tempSubHash,
            voterName: 'Atlas Verify Temp Voter',
            voterEmail: `verify-${runId}@example.test`,
            influencerId: tempInfluencerId,
            influencerNameSnapshot: 'Atlas Verify Temp Record',
            turnstileVerifiedAt: now,
            votedAt: now,
          },
        ],
        { session }
      );
    });

    console.info('[atlas-verify] Multi-document ACID transaction committed successfully.');

    // Verify duplicate googleSubHash throws E11000 on live Atlas.
    let duplicateBlocked = false;
    try {
      await VoterIdentity.create({
        googleSubHash: tempSubHash,
        emailHash: tempEmailHash,
        hasVoted: true,
        votedAt: now,
        voteId: new mongoose.Types.ObjectId(),
        deviceRiskScore: 0,
      });
    } catch (err) {
      duplicateBlocked = isDuplicateKeyError(err);
      if (!duplicateBlocked) {
        throw err;
      }
    }

    if (!duplicateBlocked) {
      throw new Error('Duplicate googleSubHash insert was NOT blocked by unique index!');
    }
    console.info('[atlas-verify] Live unique index duplicate-key protection verified (E11000).');

    // 4. Verify live /api/health endpoint against Atlas connection.
    const app = createApp(env);
    httpServer = app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => httpServer!.once('listening', resolve));
    const addr = httpServer.address() as AddressInfo;
    const resp = await fetch(`http://127.0.0.1:${addr.port}/api/health`);
    const healthJson = (await resp.json()) as {
      ok?: boolean;
      database?: { status?: string };
    };

    console.info(
      `[atlas-verify] /api/health HTTP=${resp.status} body=${JSON.stringify(healthJson)}`
    );
    if (resp.status !== 200 || !healthJson.ok || healthJson.database?.status !== 'connected') {
      throw new Error('/api/health did not return healthy 200 status with connected database.');
    }
  } catch (err) {
    console.error(`[atlas-verify] FAILED: ${sanitizeErrorMessage(err)}`);
    process.exitCode = 1;
  } finally {
    if (httpServer) {
      await new Promise<void>((resolve) => httpServer!.close(() => resolve()));
    }

    // Delete ONLY the exact temporary records created by this verification run.
    const cleanupResults = await Promise.allSettled([
      Vote.deleteOne({ _id: tempVoteId }),
      VoterIdentity.deleteOne({ _id: tempVoterIdentityId }),
      Influencer.deleteOne({ _id: tempInfluencerId }),
      RegistrationAccessCode.deleteOne({ _id: tempCodeId }),
    ]);

    const deletedSummary = cleanupResults.map((r) =>
      r.status === 'fulfilled' ? r.value.deletedCount : 'error'
    );
    console.info(
      `[atlas-verify] Temporary record cleanup counts [Vote, VoterIdentity, Influencer, Code]: ${JSON.stringify(deletedSummary)}`
    );

    const dbHealthAfter = getDatabaseHealth();
    if (dbHealthAfter.readyState !== 0) {
      await disconnectDatabase();
    }
  }
}

verifyAtlas().catch(async (err) => {
  console.error(`[atlas-verify] Fatal error: ${sanitizeErrorMessage(err)}`);
  await disconnectDatabase();
  process.exit(1);
});
