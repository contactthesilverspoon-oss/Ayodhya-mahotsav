import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import ExcelJS from 'exceljs';
import type { Response } from 'express';
import mongoose from 'mongoose';
import { AppError } from '../middleware/errorHandler.js';
import { AuditLog } from '../models/AuditLog.js';
import { DeviceRiskRecord } from '../models/DeviceRiskRecord.js';
import { ExportBatch, type ExportReportType } from '../models/ExportBatch.js';
import { Influencer } from '../models/Influencer.js';
import { Mediator } from '../models/Mediator.js';
import { RegistrationAccessCode } from '../models/RegistrationAccessCode.js';
import { Vote } from '../models/Vote.js';
import { VoterIdentity } from '../models/VoterIdentity.js';
import { recordAuditLog } from './audit.service.js';

export type ExportDataset =
  | 'participants'
  | 'voters'
  | 'votes'
  | 'mediators'
  | 'codes'
  | 'audit_logs'
  | 'device_risks'
  | 'complete_report';

export type ExportFormat = 'csv' | 'xlsx';

const EXCEL_MAX_ROWS_PER_SHEET = 1_048_000;
const ARCHIVE_ROOT_DIR = path.resolve(process.cwd(), 'exports_archive');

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
  includeDeleted = false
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

    case 'votes':
      return {
        sheetName: 'Votes',
        headers: [
          'Vote ID',
          'Voter Identity ID',
          'Voter Name',
          'Voter Email',
          'Participant ID',
          'Participant Name',
          'Export Batch ID',
          'Voted At',
          'Deleted At',
        ],
        streamRows: async (onRow) => {
          let count = 0;
          const cursor = Vote.find(activeFilter)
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
          'Risk Score',
          'Action',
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
              doc.riskScore,
              doc.action,
              doc.riskSignals.join(' | '),
              doc.influencerId ? doc.influencerId.toString() : '',
              doc.createdAt,
              doc.expiresAt,
            ]);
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
}): Promise<void> {
  const { dataset, format, includeDeleted, adminId, ipHash, res } = params;
  const specs: DatasetSpec[] =
    dataset === 'complete_report'
      ? [
          getDatasetSpec('participants', includeDeleted),
          getDatasetSpec('votes', includeDeleted),
          getDatasetSpec('voters', includeDeleted),
          getDatasetSpec('mediators', includeDeleted),
          getDatasetSpec('codes', includeDeleted),
          getDatasetSpec('audit_logs', includeDeleted),
          getDatasetSpec('device_risks', includeDeleted),
        ]
      : [getDatasetSpec(dataset, includeDeleted)];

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
  adminId: string;
  format: ExportFormat;
  batchSizeLimit: number;
  ipHash: string | null;
}) {
  const { adminId, format, batchSizeLimit, ipHash } = params;

  const batchObjectId = new mongoose.Types.ObjectId();
  const batchCode = `BATCH-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${batchObjectId.toString().slice(-6).toUpperCase()}`;

  // Claim up to batchSizeLimit unexported active votes atomically by reading sorted IDs.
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

  await fsp.mkdir(ARCHIVE_ROOT_DIR, { recursive: true });
  const archiveFilename = `${batchCode}.${format}`;
  const archiveFilePath = path.join(ARCHIVE_ROOT_DIR, archiveFilename);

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

    const fileStream = fs.createWriteStream(archiveFilePath);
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

    // Verify written file checksum from disk before marking batch verified.
    const fileHash = crypto.createHash('sha256');
    for await (const chunk of fs.createReadStream(archiveFilePath)) {
      fileHash.update(chunk as Buffer);
    }
    const diskChecksum = fileHash.digest('hex');

    const countMatches = outputResult.recordCount === claimedIds.length;
    const checksumMatches = diskChecksum === outputResult.checksumSha256;

    if (countMatches && checksumMatches) {
      await Vote.updateMany(
        { _id: mongoose.trusted({ $in: claimedIds }), exportBatchId: null },
        { $set: { exportBatchId: batchDoc._id } }
      );
    }

    batchDoc.recordCount = outputResult.recordCount;
    batchDoc.fileChecksumSha256 = diskChecksum;
    batchDoc.status = 'completed';
    batchDoc.verificationStatus =
      countMatches && checksumMatches ? 'verified' : 'mismatch';
    batchDoc.archiveStatus =
      countMatches && checksumMatches ? 'archived' : 'failed';
    batchDoc.archiveLocation = archiveFilename;
    await batchDoc.save();

    await recordAuditLog({
      actorId: adminId,
      actorRole: 'admin',
      action: 'EXPORT_BATCH_CREATED',
      targetType: 'ExportBatch',
      targetId: batchDoc._id.toString(),
      outcome: batchDoc.verificationStatus === 'verified' ? 'success' : 'failure',
      metadata: {
        batchCode,
        format,
        recordCount: batchDoc.recordCount,
        verificationStatus: batchDoc.verificationStatus,
      },
      ipHash,
    });

    return batchDoc;
  } catch (err) {
    batchDoc.status = 'failed';
    batchDoc.archiveStatus = 'failed';
    batchDoc.errorMessage = err instanceof Error ? err.message.slice(0, 480) : 'Export failed';
    await batchDoc.save();
    throw err;
  }
}

export async function verifyArchiveBatchFile(batchId: string) {
  if (!mongoose.isValidObjectId(batchId)) {
    throw new AppError('Invalid export batch ID.', 400, 'INVALID_ID');
  }
  const batch = await ExportBatch.findById(batchId);
  if (!batch || !batch.archiveLocation) {
    throw new AppError('Export batch archive not found.', 404, 'BATCH_NOT_FOUND');
  }

  const safeName = path.basename(batch.archiveLocation);
  const fullPath = path.join(ARCHIVE_ROOT_DIR, safeName);
  if (!fs.existsSync(fullPath)) {
    batch.archiveStatus = 'failed';
    batch.verificationStatus = 'mismatch';
    await batch.save();
    throw new AppError('Archive file missing from local archive storage.', 404, 'ARCHIVE_MISSING');
  }

  const fileHash = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(fullPath)) {
    fileHash.update(chunk as Buffer);
  }
  const diskChecksum = fileHash.digest('hex');

  const matches = diskChecksum === batch.fileChecksumSha256;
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

export function resolveArchiveFileForDownload(archiveLocation: string): string {
  const safeName = path.basename(archiveLocation);
  const fullPath = path.join(ARCHIVE_ROOT_DIR, safeName);
  if (!fs.existsSync(fullPath)) {
    throw new AppError(
      'Archived file is not present on this server instance (ephemeral disk may have reset). Re-run a fresh export.',
      404,
      'ARCHIVE_FILE_MISSING'
    );
  }
  return fullPath;
}
