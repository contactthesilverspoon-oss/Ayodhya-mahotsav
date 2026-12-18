import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import ExcelJS from 'exceljs';
import type { Response } from 'express';
import mongoose from 'mongoose';
import type { AppEnv } from '../config/env.js';
import {
  resolveStoredAwardCategory,
  type ParticipantAwardCategory,
} from '../constants/awards.js';
import { AppError } from '../middleware/errorHandler.js';
import { AuditLog } from '../models/AuditLog.js';
import { DeviceRiskRecord } from '../models/DeviceRiskRecord.js';
import { ExportBatch, type ExportReportType } from '../models/ExportBatch.js';
import { Influencer } from '../models/Influencer.js';
import { Mediator } from '../models/Mediator.js';
import { RegistrationAccessCode } from '../models/RegistrationAccessCode.js';
import { Vote } from '../models/Vote.js';
import { VoterIdentity } from '../models/VoterIdentity.js';
import { VoterProfile } from '../models/VoterProfile.js';
import {
  createArchiveStorageDriver,
  type ArchiveStorageDriver,
} from './archiveStorage.service.js';
import { recordAuditLog } from './audit.service.js';
import { getAuthoritativeAwardLeaderboard } from './leaderboard.service.js';
import {
  decryptVoterProfileDoc,
  type DecryptedVoterProfile,
} from './voterProfile.service.js';

export type ExportDataset =
  | 'participants'
  | 'voters'
  | 'voter_profiles'
  | 'votes'
  | 'mediators'
  | 'codes'
  | 'audit_logs'
  | 'device_risks'
  | 'leaderboard'
  | 'complete_report';

export type ExportFormat = 'csv' | 'xlsx';

const EXCEL_MAX_ROWS_PER_SHEET = 1_048_000;

export function escapeCsvCell(value: unknown): string {
  if (value === null || value === undefined) {
    return '';
  }
  let text = value instanceof Date ? value.toISOString() : String(value);
  // Neutralize spreadsheet formula injection (=, +, -, @, tab, CR)
  if (/^[=+\-@\t\r]/.test(text)) {
    text = `'${text}`;
  }
  if (/[",\n\r]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

function formatCsvRow(values: unknown[]): string {
  return `${values.map(escapeCsvCell).join(',')}\r\n`;
}

interface DatasetSpec {
  sheetName: string;
  headers: string[];
  streamRows: (onRow: (row: unknown[]) => Promise<void>) => Promise<number>;
}

function getDatasetSpec(
  dataset: Exclude<ExportDataset, 'complete_report'>,
  includeDeleted = false,
  env?: AppEnv
): DatasetSpec {
  const activeFilter = includeDeleted ? {} : { deletedAt: null };

  switch (dataset) {
    case 'participants':
      return {
        sheetName: 'Participants',
        headers: [
          'Participant ID',
          'Full Name',
          'Slug',
          'Award Category',
          'Email',
          'Phone',
          'Instagram URL',
          'Approval Status',
          'Active',
          'Public Link Active',
          'Vote Count',
          'Rejection Reason',
          'Deleted At',
          'Registered At',
        ],
        streamRows: async (onRow) => {
          let count = 0;
          const cursor = Influencer.find(activeFilter)
            .sort({ _id: 1 })
            .lean()
            .cursor({ batchSize: 500 });
          for await (const doc of cursor) {
            count += 1;
            await onRow([
              doc._id.toString(),
              doc.fullName,
              doc.slug,
              resolveStoredAwardCategory(doc.awardCategory),
              doc.email,
              doc.phone,
              doc.instagramUrl,
              doc.approvalStatus,
              doc.isActive,
              doc.publicLinkActive,
              doc.voteCount,
              doc.rejectionReason ?? '',
              doc.deletedAt ?? '',
              doc.createdAt,
            ]);
          }
          return count;
        },
      };

    case 'voters':
      return {
        sheetName: 'VoterIdentities',
        headers: [
          'Voter Identity ID',
          'Protected Identity Prefix',
          'Has Voted',
          'Vote ID',
          'Device Risk Score',
          'Voted At',
        ],
        streamRows: async (onRow) => {
          let count = 0;
          const cursor = VoterIdentity.find({})
            .sort({ _id: 1 })
            .lean()
            .cursor({ batchSize: 500 });
          for await (const doc of cursor) {
            count += 1;
            await onRow([
              doc._id.toString(),
              `${doc.googleSubHash.slice(0, 12)}...`,
              doc.hasVoted,
              doc.voteId.toString(),
              doc.deviceRiskScore,
              doc.votedAt,
            ]);
          }
          return count;
        },
      };

    case 'voter_profiles':
      return {
        sheetName: 'VoterProfiles',
        headers: [
          'Voter Profile ID',
          'Full Name',
          'Verified Email',
          'Age',
          'Phone',
          'Full Residential Address',
          'Country Code',
          'Geo Decision',
          'Anonymizer Check',
          'Geo Checked At',
          'Submitted At',
          'Has Voted',
          'Vote Review Status',
        ],
        streamRows: async (onRow) => {
          if (!env) {
            return 0;
          }
          const voteStatusBySub = new Map<string, string>();
          const voteCursor = Vote.find({})
            .select('googleSubHash reviewStatus deletedAt')
            .lean()
            .cursor({ batchSize: 500 });
          for await (const v of voteCursor) {
            voteStatusBySub.set(
              v.googleSubHash,
              v.deletedAt ? 'archived' : (v.reviewStatus ?? 'approved')
            );
          }

          let count = 0;
          const cursor = VoterProfile.find({})
            .sort({ _id: 1 })
            .lean()
            .cursor({ batchSize: 500 });
          for await (const doc of cursor) {
            count += 1;
            const p = decryptVoterProfileDoc(env, doc);
            const voteReview = voteStatusBySub.get(p.googleSubHash);
            await onRow([
              p.id,
              p.fullName,
              p.verifiedEmail,
              p.age,
              p.phone,
              p.residentialAddress,
              p.geoCountryCode ?? '',
              p.geoDecision ?? '',
              p.anonymizerDecision ?? '',
              p.geoCheckedAt ?? '',
              p.submittedAt,
              Boolean(voteReview),
              voteReview ?? 'not_voted',
            ]);
          }
          return count;
        },
      };

    case 'votes':
      return {
        sheetName: 'Votes',
        headers: [
          'Vote ID',
          'Voter Identity ID',
          'Voter Name',
          'Voter Email',
          'Voter Age',
          'Voter Phone',
          'Voter Residential Address',
          'Participant ID',
          'Participant Name',
          'Award Category',
          'Review Status',
          'Risk Level',
          'Risk Score',
          'IP Distinct (24h)',
          'IP Distinct (Lifetime)',
          'Install Distinct (24h)',
          'Country Code',
          'Geo Decision',
          'Anonymizer Check',
          'Geo Checked At',
          'Risk Signals',
          'Reviewed At',
          'Export Batch ID',
          'Voted At',
          'Deleted At',
        ],
        streamRows: async (onRow) => {
          const categoryMap = new Map<string, ParticipantAwardCategory>();
          const infCursor = Influencer.find({})
            .select('_id awardCategory')
            .lean()
            .cursor({ batchSize: 500 });
          for await (const inf of infCursor) {
            categoryMap.set(
              inf._id.toString(),
              resolveStoredAwardCategory(inf.awardCategory)
            );
          }

          const profileBySub = new Map<string, DecryptedVoterProfile>();
          if (env) {
            const pCursor = VoterProfile.find({})
              .lean()
              .cursor({ batchSize: 500 });
            for await (const pDoc of pCursor) {
              try {
                const decrypted = decryptVoterProfileDoc(env, pDoc);
                profileBySub.set(decrypted.googleSubHash, decrypted);
              } catch {
                // Skip unreadable record gracefully
              }
            }
          }

          let count = 0;
          const cursor = Vote.find(activeFilter)
            .sort({ _id: 1 })
            .lean()
            .cursor({ batchSize: 500 });
          for await (const doc of cursor) {
            count += 1;
            const profile = profileBySub.get(doc.googleSubHash);
            await onRow([
              doc._id.toString(),
              doc.voterIdentityId.toString(),
              profile?.fullName ?? doc.voterName,
              profile?.verifiedEmail ?? doc.voterEmail,
              profile?.age ?? '',
              profile?.phone ?? '',
              profile?.residentialAddress ?? '',
              doc.influencerId.toString(),
              doc.influencerNameSnapshot,
              categoryMap.get(doc.influencerId.toString()) ?? 'Unassigned',
              doc.reviewStatus ?? 'approved',
              doc.riskLevel ?? 'normal',
              doc.riskScore ?? 0,
              doc.ipDistinctAccounts24h ?? 1,
              doc.ipDistinctAccountsLifetime ?? 1,
              doc.installDistinctAccounts24h ?? 1,
              doc.geoCountryCode ?? '',
              doc.geoDecision ?? '',
              doc.anonymizerDecision ?? '',
              doc.geoCheckedAt ?? '',
              Array.isArray(doc.riskSignals) ? doc.riskSignals.join(' | ') : '',
              doc.reviewedAt ?? '',
              doc.exportBatchId ? doc.exportBatchId.toString() : '',
              doc.votedAt,
              doc.deletedAt ?? '',
            ]);
          }
          return count;
        },
      };

    case 'mediators':
      return {
        sheetName: 'Mediators',
        headers: [
          'Mediator ID',
          'Name',
          'Email',
          'Phone',
          'Active',
          'Last Login At',
          'Deleted At',
          'Created At',
        ],
        streamRows: async (onRow) => {
          let count = 0;
          const cursor = Mediator.find(activeFilter)
            .sort({ _id: 1 })
            .lean()
            .cursor({ batchSize: 500 });
          for await (const doc of cursor) {
            count += 1;
            await onRow([
              doc._id.toString(),
              doc.name,
              doc.email,
              doc.phone ?? '',
              doc.isActive,
              doc.lastLoginAt ?? '',
              doc.deletedAt ?? '',
              doc.createdAt,
            ]);
          }
          return count;
        },
      };

    case 'codes':
      return {
        sheetName: 'RegistrationCodes',
        headers: [
          'Code ID',
          'Label',
          'Code Last 4',
          'Status',
          'Issued By ID',
          'Issued By Role',
          'Expires At',
          'Redeemed At',
          'Revoked At',
          'Deleted At',
          'Created At',
        ],
        streamRows: async (onRow) => {
          let count = 0;
          const cursor = RegistrationAccessCode.find(activeFilter)
            .sort({ _id: 1 })
            .lean()
            .cursor({ batchSize: 500 });
          for await (const doc of cursor) {
            count += 1;
            await onRow([
              doc._id.toString(),
              doc.label,
              doc.codeLast4,
              doc.status,
              doc.issuedById.toString(),
              doc.issuedByRole,
              doc.expiresAt,
              doc.redeemedAt ?? '',
              doc.revokedAt ?? '',
              doc.deletedAt ?? '',
              doc.createdAt,
            ]);
          }
          return count;
        },
      };

    case 'audit_logs':
      return {
        sheetName: 'AuditLogs',
        headers: [
          'Audit ID',
          'Timestamp',
          'Actor ID',
          'Actor Role',
          'Action',
          'Target Type',
          'Target ID',
          'Outcome',
          'Metadata JSON',
        ],
        streamRows: async (onRow) => {
          let count = 0;
          const cursor = AuditLog.find({})
            .sort({ _id: 1 })
            .lean()
            .cursor({ batchSize: 500 });
          for await (const doc of cursor) {
            count += 1;
            await onRow([
              doc._id.toString(),
              doc.createdAt,
              doc.actorId ?? '',
              doc.actorRole,
              doc.action,
              doc.targetType ?? '',
              doc.targetId ?? '',
              doc.outcome,
              JSON.stringify(doc.metadata ?? {}),
            ]);
          }
          return count;
        },
      };

    case 'device_risks':
      return {
        sheetName: 'DeviceRiskRecords',
        headers: [
          'Risk Record ID',
          'Risk Level',
          'Risk Score',
          'Action',
          'Review Status',
          'IP Distinct (24h)',
          'IP Distinct (Lifetime)',
          'Install Distinct (24h)',
          'Country Code',
          'Geo Decision',
          'Anonymizer Check',
          'Geo Checked At',
          'Signals',
          'Participant ID',
          'Created At',
          'Expires At',
        ],
        streamRows: async (onRow) => {
          let count = 0;
          const cursor = DeviceRiskRecord.find({})
            .sort({ _id: 1 })
            .lean()
            .cursor({ batchSize: 500 });
          for await (const doc of cursor) {
            count += 1;
            await onRow([
              doc._id.toString(),
              doc.riskLevel ?? 'normal',
              doc.riskScore,
              doc.action,
              doc.reviewStatus ?? 'not_required',
              doc.ipDistinctAccounts24h ?? 1,
              doc.ipDistinctAccountsLifetime ?? 1,
              doc.installDistinctAccounts24h ?? 1,
              doc.geoCountryCode ?? '',
              doc.geoDecision ?? '',
              doc.anonymizerDecision ?? '',
              doc.geoCheckedAt ?? '',
              doc.riskSignals.join(' | '),
              doc.influencerId ? doc.influencerId.toString() : '',
              doc.createdAt,
              doc.expiresAt,
            ]);
          }
          return count;
        },
      };

    case 'leaderboard':
      return {
        sheetName: 'AwardsLeaderboard',
        headers: [
          'Award Category',
          'Rank',
          'Participant ID',
          'Full Name',
          'Slug',
          'Approval Status',
          'Active Votes',
          'Latest Vote At',
          'Is Current Leader',
        ],
        streamRows: async (onRow) => {
          const result = await getAuthoritativeAwardLeaderboard();
          let count = 0;
          for (const bucket of result.categories) {
            for (const entry of bucket.entries) {
              count += 1;
              await onRow([
                bucket.category,
                entry.rank,
                entry.influencerId,
                entry.fullName,
                entry.slug,
                entry.approvalStatus,
                entry.voteCount,
                entry.latestVoteAt ?? '',
                entry.isLeader,
              ]);
            }
          }
          return count;
        },
      };
  }
}

async function streamSpecsToCsv(
  specs: DatasetSpec[],
  writable: NodeJS.WritableStream,
  includeSectionHeaders: boolean
): Promise<{ recordCount: number; checksumSha256: string }> {
  const hash = crypto.createHash('sha256');
  const writeChunk = async (chunk: string) => {
    hash.update(chunk, 'utf8');
    if (!writable.write(chunk)) {
      await new Promise<void>((resolve) => writable.once('drain', resolve));
    }
  };

  let totalCount = 0;
  for (const spec of specs) {
    if (includeSectionHeaders) {
      await writeChunk(formatCsvRow([`# SECTION: ${spec.sheetName}`]));
    }
    await writeChunk(formatCsvRow(spec.headers));
    const count = await spec.streamRows(async (row) => {
      await writeChunk(formatCsvRow(row));
    });
    totalCount += count;
    if (includeSectionHeaders) {
      await writeChunk('\r\n');
    }
  }

  return {
    recordCount: totalCount,
    checksumSha256: hash.digest('hex'),
  };
}

async function streamSpecsToXlsx(
  specs: DatasetSpec[],
  writable: NodeJS.WritableStream,
  endWritable = true
): Promise<{ recordCount: number; checksumSha256: string }> {
  const passThrough = new PassThrough();
  const hash = crypto.createHash('sha256');

  const pipeDone = new Promise<void>((resolve, reject) => {
    passThrough.on('data', (chunk: Buffer) => {
      hash.update(chunk);
    });
    passThrough.on('error', reject);
    writable.on('error', reject);
    if (endWritable) {
      writable.on('finish', resolve);
    } else {
      passThrough.on('end', resolve);
    }
    passThrough.pipe(writable, { end: endWritable });
  });

  const workbook = new ExcelJS.stream.xlsx.WorkbookWriter({
    stream: passThrough,
    useStyles: false,
    useSharedStrings: false,
  });

  let totalCount = 0;

  for (const spec of specs) {
    let partIdx = 1;
    let rowsInSheet = 0;
    let sheet = workbook.addWorksheet(`${spec.sheetName}`);
    sheet.addRow(spec.headers).commit();

    const count = await spec.streamRows(async (row) => {
      if (rowsInSheet >= EXCEL_MAX_ROWS_PER_SHEET) {
        await sheet.commit();
        partIdx += 1;
        rowsInSheet = 0;
        sheet = workbook.addWorksheet(`${spec.sheetName}_${partIdx}`);
        sheet.addRow(spec.headers).commit();
      }
      sheet.addRow(
        row.map((cell) => (cell instanceof Date ? cell.toISOString() : cell))
      ).commit();
      rowsInSheet += 1;
    });

    await sheet.commit();
    totalCount += count;
  }

  await workbook.commit();
  await pipeDone;

  return {
    recordCount: totalCount,
    checksumSha256: hash.digest('hex'),
  };
}

export async function streamDirectDatasetExport(params: {
  dataset: ExportDataset;
  format: ExportFormat;
  includeDeleted: boolean;
  adminId: string;
  ipHash: string | null;
  res: Response;
  env?: AppEnv;
}): Promise<void> {
  const { dataset, format, includeDeleted, adminId, ipHash, res, env } = params;
  const specs: DatasetSpec[] =
    dataset === 'complete_report'
      ? [
          getDatasetSpec('participants', includeDeleted, env),
          getDatasetSpec('leaderboard', includeDeleted, env),
          getDatasetSpec('voter_profiles', includeDeleted, env),
          getDatasetSpec('votes', includeDeleted, env),
          getDatasetSpec('voters', includeDeleted, env),
          getDatasetSpec('mediators', includeDeleted, env),
          getDatasetSpec('codes', includeDeleted, env),
          getDatasetSpec('audit_logs', includeDeleted, env),
          getDatasetSpec('device_risks', includeDeleted, env),
        ]
      : [getDatasetSpec(dataset, includeDeleted, env)];

  const timestampTag = new Date().toISOString().replace(/[:.]/g, '-');
  const filename = `ayodhya-${dataset}-${timestampTag}.${format}`;

  res.setHeader(
    'Content-Type',
    format === 'csv'
      ? 'text/csv; charset=utf-8'
      : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  );
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.setHeader('Cache-Control', 'no-store');

  let result: { recordCount: number; checksumSha256: string };
  if (format === 'csv') {
    result = await streamSpecsToCsv(specs, res, dataset === 'complete_report');
  } else {
    result = await streamSpecsToXlsx(specs, res, false);
  }

  await recordAuditLog({
    actorId: adminId,
    actorRole: 'admin',
    action: 'DATA_EXPORTED',
    targetType: 'Export',
    targetId: filename,
    outcome: 'success',
    metadata: {
      dataset,
      format,
      recordCount: result.recordCount,
      checksumSha256: result.checksumSha256,
    },
    ipHash,
  });

  res.end();
}

export async function createVoteArchiveBatch(params: {
  env: AppEnv;
  adminId: string;
  format: ExportFormat;
  batchSizeLimit: number;
  ipHash: string | null;
  storageDriver?: ArchiveStorageDriver;
}) {
  const { env, adminId, format, batchSizeLimit, ipHash, storageDriver } = params;
  const driver = createArchiveStorageDriver(env, storageDriver);

  const batchObjectId = new mongoose.Types.ObjectId();
  const batchCode = `BATCH-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${batchObjectId.toString().slice(-6).toUpperCase()}`;

  // Claim up to batchSizeLimit unexported active votes sorted by ID.
  const candidateVotes = await Vote.find({
    exportBatchId: null,
    deletedAt: null,
  })
    .sort({ _id: 1 })
    .limit(batchSizeLimit)
    .select('_id votedAt')
    .lean();

  if (candidateVotes.length === 0) {
    throw new AppError(
      'There are no unexported votes available to batch.',
      404,
      'NO_UNEXPORTED_VOTES'
    );
  }

  const firstVote = candidateVotes[0]!;
  const lastVote = candidateVotes[candidateVotes.length - 1]!;
  const claimedIds = candidateVotes.map((v) => v._id);

  const archiveFilename = `${batchCode}.${format}`;
  const tempFilePath = path.join(
    os.tmpdir(),
    `ayodhya-${batchCode}-${crypto.randomBytes(6).toString('hex')}.${format}`
  );
  const contentType =
    format === 'csv'
      ? 'text/csv; charset=utf-8'
      : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

  const batchDoc = await ExportBatch.create({
    _id: batchObjectId,
    batchCode,
    format,
    reportType: 'batch_report' as ExportReportType,
    recordCount: 0,
    batchSizeLimit,
    startVoteId: firstVote._id,
    endVoteId: lastVote._id,
    startVotedAt: firstVote.votedAt,
    endVotedAt: lastVote.votedAt,
    requestedByAdminId: new mongoose.Types.ObjectId(adminId),
    status: 'processing',
    verificationStatus: 'unverified',
    archiveStatus: 'pending',
  });

  try {
    const spec: DatasetSpec = {
      sheetName: 'VotesBatch',
      headers: [
        'Vote ID',
        'Voter Identity ID',
        'Voter Name',
        'Voter Email',
        'Participant ID',
        'Participant Name',
        'Vote Timestamp',
        'Batch Code',
      ],
      streamRows: async (onRow) => {
        let count = 0;
        const cursor = Vote.find({
          _id: mongoose.trusted({ $in: claimedIds }),
          deletedAt: null,
        })
          .sort({ _id: 1 })
          .lean()
          .cursor({ batchSize: 500 });

        for await (const doc of cursor) {
          count += 1;
          await onRow([
            doc._id.toString(),
            doc.voterIdentityId.toString(),
            doc.voterName,
            doc.voterEmail,
            doc.influencerId.toString(),
            doc.influencerNameSnapshot,
            doc.votedAt,
            batchCode,
          ]);
        }
        return count;
      },
    };

    const fileStream = fs.createWriteStream(tempFilePath);
    let outputResult: { recordCount: number; checksumSha256: string };
    if (format === 'csv') {
      outputResult = await streamSpecsToCsv([spec], fileStream, false);
      await new Promise<void>((resolve, reject) => {
        fileStream.on('error', reject);
        fileStream.end(() => resolve());
      });
    } else {
      outputResult = await streamSpecsToXlsx([spec], fileStream);
    }

    // Verify written file checksum from disk before uploading to archive storage.
    const fileHash = crypto.createHash('sha256');
    for await (const chunk of fs.createReadStream(tempFilePath)) {
      fileHash.update(chunk as Buffer);
    }
    const diskChecksum = fileHash.digest('hex');

    const countMatches = outputResult.recordCount === claimedIds.length;
    const diskChecksumMatches = diskChecksum === outputResult.checksumSha256;
    if (!countMatches || !diskChecksumMatches) {
      throw new AppError(
        'Export verification failed before archive upload (record count or checksum mismatch).',
        500,
        'EXPORT_INTEGRITY_MISMATCH'
      );
    }

    const storedLocation = await driver.uploadFile({
      filename: archiveFilename,
      filePath: tempFilePath,
      contentType,
      sha256Hex: diskChecksum,
    });

    // Read back from archive storage and confirm SHA-256 matches before marking verified.
    const storedChecksum = await driver.computeStoredSha256(storedLocation);
    const storedMatches = storedChecksum === diskChecksum;

    if (!storedMatches) {
      batchDoc.status = 'failed';
      batchDoc.verificationStatus = 'mismatch';
      batchDoc.archiveStatus = 'failed';
      batchDoc.archiveLocation = storedLocation;
      batchDoc.errorMessage = 'Uploaded archive SHA-256 checksum mismatch.';
      await batchDoc.save();
      throw new AppError(
        'Archive integrity verification failed after upload.',
        502,
        'ARCHIVE_CHECKSUM_MISMATCH'
      );
    }

    await Vote.updateMany(
      { _id: mongoose.trusted({ $in: claimedIds }), exportBatchId: null },
      { $set: { exportBatchId: batchDoc._id } }
    );

    batchDoc.recordCount = outputResult.recordCount;
    batchDoc.fileChecksumSha256 = storedChecksum;
    batchDoc.status = 'completed';
    batchDoc.verificationStatus = 'verified';
    batchDoc.archiveStatus = 'archived';
    batchDoc.archiveLocation = storedLocation;
    await batchDoc.save();

    await recordAuditLog({
      actorId: adminId,
      actorRole: 'admin',
      action: 'EXPORT_BATCH_CREATED',
      targetType: 'ExportBatch',
      targetId: batchDoc._id.toString(),
      outcome: 'success',
      metadata: {
        batchCode,
        format,
        recordCount: batchDoc.recordCount,
        verificationStatus: batchDoc.verificationStatus,
        storageMode: driver.mode,
      },
      ipHash,
    });

    return batchDoc;
  } catch (err) {
    batchDoc.status = 'failed';
    batchDoc.archiveStatus = 'failed';
    if (batchDoc.verificationStatus !== 'mismatch') {
      batchDoc.verificationStatus = 'unverified';
    }
    batchDoc.errorMessage = err instanceof Error ? err.message.slice(0, 480) : 'Export failed';
    await batchDoc.save();
    throw err;
  } finally {
    await fsp.rm(tempFilePath, { force: true }).catch(() => undefined);
  }
}

function selectDriverForStoredLocation(
  env: AppEnv,
  location: string,
  overrideDriver?: ArchiveStorageDriver
): ArchiveStorageDriver {
  if (overrideDriver) {
    return overrideDriver;
  }
  const driver = createArchiveStorageDriver(env);
  if (location.startsWith('s3://') && !driver.isDurable) {
    throw new AppError(
      'Archive is stored in remote R2/S3 storage, but ARCHIVE_STORAGE_* credentials are not configured on this instance.',
      503,
      'ARCHIVE_STORAGE_UNCONFIGURED'
    );
  }
  if (!location.startsWith('s3://') && driver.isDurable) {
    // Legacy local:// records on an upgraded instance read through local fallback.
    return createArchiveStorageDriver({ ...env, archiveStorageConfigured: false });
  }
  return driver;
}

export async function verifyArchiveBatchFile(
  env: AppEnv,
  batchId: string,
  overrideDriver?: ArchiveStorageDriver
) {
  if (!mongoose.isValidObjectId(batchId)) {
    throw new AppError('Invalid export batch ID.', 400, 'INVALID_ID');
  }
  const batch = await ExportBatch.findById(batchId);
  if (!batch || !batch.archiveLocation) {
    throw new AppError('Export batch archive not found.', 404, 'BATCH_NOT_FOUND');
  }

  const driver = selectDriverForStoredLocation(env, batch.archiveLocation, overrideDriver);
  let storedChecksum: string;
  try {
    storedChecksum = await driver.computeStoredSha256(batch.archiveLocation);
  } catch (err) {
    batch.archiveStatus = 'failed';
    batch.verificationStatus = 'mismatch';
    await batch.save();
    throw err;
  }

  const matches = storedChecksum === batch.fileChecksumSha256;
  batch.verificationStatus = matches ? 'verified' : 'mismatch';
  batch.archiveStatus = matches ? 'archived' : 'failed';
  await batch.save();

  return {
    id: batch._id.toString(),
    batchCode: batch.batchCode,
    verificationStatus: batch.verificationStatus,
    archiveStatus: batch.archiveStatus,
    checksumMatches: matches,
  };
}

export async function streamArchiveBatchDownload(
  env: AppEnv,
  batchId: string,
  res: Response,
  overrideDriver?: ArchiveStorageDriver
): Promise<void> {
  if (!mongoose.isValidObjectId(batchId)) {
    throw new AppError('Invalid batch ID.', 400, 'INVALID_ID');
  }
  const batch = await ExportBatch.findById(batchId).lean();
  if (!batch || !batch.archiveLocation) {
    throw new AppError('Export batch not found.', 404, 'BATCH_NOT_FOUND');
  }

  const driver = selectDriverForStoredLocation(env, batch.archiveLocation, overrideDriver);
  const readStream = await driver.openReadStream(batch.archiveLocation);

  const filename = `${batch.batchCode}.${batch.format}`;
  res.setHeader(
    'Content-Type',
    batch.format === 'csv'
      ? 'text/csv; charset=utf-8'
      : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  );
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.setHeader('Cache-Control', 'no-store');

  await new Promise<void>((resolve, reject) => {
    readStream.on('error', reject);
    res.on('error', reject);
    res.on('finish', resolve);
    readStream.pipe(res);
  });
}
