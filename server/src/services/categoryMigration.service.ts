import mongoose from 'mongoose';
import {
  AWARD_CATEGORIES,
  UNASSIGNED_AWARD_CATEGORY,
  mapLegacyAwardCategoryForMigration,
  type ParticipantAwardCategory,
} from '../constants/awards.js';
import { recordAuditLog } from './audit.service.js';

export interface CategoryMigrationSummary {
  dryRun: boolean;
  scannedCount: number;
  updatedCount: number;
  alreadyCanonicalCount: number;
  alreadyUnassignedCount: number;
  preservedRenameCount: number;
  markedUnassignedFromMissingCount: number;
  markedUnassignedFromAmbiguousCount: number;
  changes: Array<{
    influencerId: string;
    slug: string;
    previousRawValue: string | null;
    newCategory: ParticipantAwardCategory;
    reason: 'missing' | 'ambiguous' | 'unambiguous_rename';
  }>;
}

/**
 * Safely migrates existing `influencers` documents without resetting or deleting
 * any participants or votes. Missing or ambiguous values become `'Unassigned'`,
 * exact canonical values stay untouched, and unambiguous legacy labels normalize cleanly.
 */
export async function migrateParticipantAwardCategories(options?: {
  dryRun?: boolean;
}): Promise<CategoryMigrationSummary> {
  const dryRun = Boolean(options?.dryRun);
  const db = mongoose.connection.db;
  if (!db) {
    throw new Error('MongoDB connection is required to run category migration.');
  }

  const collection = db.collection('influencers');
  const cursor = collection.find(
    {},
    { projection: { _id: 1, slug: 1, awardCategory: 1 } }
  );

  const summary: CategoryMigrationSummary = {
    dryRun,
    scannedCount: 0,
    updatedCount: 0,
    alreadyCanonicalCount: 0,
    alreadyUnassignedCount: 0,
    preservedRenameCount: 0,
    markedUnassignedFromMissingCount: 0,
    markedUnassignedFromAmbiguousCount: 0,
    changes: [],
  };

  for await (const doc of cursor) {
    summary.scannedCount += 1;
    const raw = doc.awardCategory as unknown;
    const target = mapLegacyAwardCategoryForMigration(raw);

    if (
      typeof raw === 'string' &&
      (AWARD_CATEGORIES as readonly string[]).includes(raw) &&
      raw === target
    ) {
      summary.alreadyCanonicalCount += 1;
      continue;
    }

    if (raw === UNASSIGNED_AWARD_CATEGORY && target === UNASSIGNED_AWARD_CATEGORY) {
      summary.alreadyUnassignedCount += 1;
      continue;
    }

    let reason: 'missing' | 'ambiguous' | 'unambiguous_rename';
    if (typeof raw !== 'string' || raw.trim().length === 0) {
      reason = 'missing';
      summary.markedUnassignedFromMissingCount += 1;
    } else if (target === UNASSIGNED_AWARD_CATEGORY) {
      reason = 'ambiguous';
      summary.markedUnassignedFromAmbiguousCount += 1;
    } else {
      reason = 'unambiguous_rename';
      summary.preservedRenameCount += 1;
    }

    if (!dryRun) {
      await collection.updateOne(
        { _id: doc._id },
        { $set: { awardCategory: target } }
      );
    }

    summary.updatedCount += 1;
    summary.changes.push({
      influencerId: String(doc._id),
      slug: typeof doc.slug === 'string' ? doc.slug : '',
      previousRawValue: typeof raw === 'string' ? raw : null,
      newCategory: target,
      reason,
    });
  }

  if (!dryRun && summary.updatedCount > 0) {
    await recordAuditLog({
      actorRole: 'system',
      action: 'AWARD_CATEGORIES_MIGRATED',
      targetType: 'Influencer',
      outcome: 'success',
      metadata: {
        scannedCount: summary.scannedCount,
        updatedCount: summary.updatedCount,
        preservedRenameCount: summary.preservedRenameCount,
        markedUnassignedFromMissingCount: summary.markedUnassignedFromMissingCount,
        markedUnassignedFromAmbiguousCount: summary.markedUnassignedFromAmbiguousCount,
      },
    });
  }

  return summary;
}
