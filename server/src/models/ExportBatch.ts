import mongoose, { Schema, type Document, type Types } from 'mongoose';

export type ExportReportType =
  | 'participants'
  | 'voters'
  | 'votes'
  | 'mediators'
  | 'codes'
  | 'audit_logs'
  | 'device_risks'
  | 'complete_report'
  | 'complete_votes'
  | 'influencer_summary'
  | 'daily_summary'
  | 'batch_report';

export interface IExportBatch extends Document {
  batchCode: string;
  format: 'csv' | 'xlsx';
  reportType: ExportReportType;
  recordCount: number;
  batchSizeLimit: number;
  startVoteId: Types.ObjectId | null;
  endVoteId: Types.ObjectId | null;
  startVotedAt: Date | null;
  endVotedAt: Date | null;
  requestedByAdminId: Types.ObjectId;
  status: 'queued' | 'processing' | 'completed' | 'failed';
  verificationStatus: 'unverified' | 'verified' | 'mismatch';
  fileChecksumSha256: string | null;
  archiveStatus: 'pending' | 'archived' | 'failed';
  archiveLocation: string | null;
  cleanupConfirmedAt: Date | null;
  cleanupConfirmedByAdminId: Types.ObjectId | null;
  errorMessage: string | null;
  createdAt: Date;
  updatedAt: Date;
}

const exportBatchSchema = new Schema<IExportBatch>(
  {
    batchCode: {
      type: String,
      required: true,
      unique: true,
      trim: true,
      maxlength: 64,
    },
    format: {
      type: String,
      enum: ['csv', 'xlsx'],
      required: true,
    },
    reportType: {
      type: String,
      enum: [
        'participants',
        'voters',
        'votes',
        'mediators',
        'codes',
        'audit_logs',
        'device_risks',
        'complete_report',
        'complete_votes',
        'influencer_summary',
        'daily_summary',
        'batch_report',
      ],
      required: true,
    },
    recordCount: {
      type: Number,
      default: 0,
      min: 0,
      required: true,
    },
    batchSizeLimit: {
      type: Number,
      default: 300000,
      min: 1,
      required: true,
    },
    startVoteId: {
      type: Schema.Types.ObjectId,
      default: null,
    },
    endVoteId: {
      type: Schema.Types.ObjectId,
      default: null,
    },
    startVotedAt: {
      type: Date,
      default: null,
    },
    endVotedAt: {
      type: Date,
      default: null,
    },
    requestedByAdminId: {
      type: Schema.Types.ObjectId,
      ref: 'Admin',
      required: true,
    },
    status: {
      type: String,
      enum: ['queued', 'processing', 'completed', 'failed'],
      default: 'queued',
      required: true,
    },
    verificationStatus: {
      type: String,
      enum: ['unverified', 'verified', 'mismatch'],
      default: 'unverified',
      required: true,
    },
    fileChecksumSha256: {
      type: String,
      default: null,
    },
    archiveStatus: {
      type: String,
      enum: ['pending', 'archived', 'failed'],
      default: 'pending',
      required: true,
    },
    archiveLocation: {
      type: String,
      default: null,
      maxlength: 512,
    },
    cleanupConfirmedAt: {
      type: Date,
      default: null,
    },
    cleanupConfirmedByAdminId: {
      type: Schema.Types.ObjectId,
      ref: 'Admin',
      default: null,
    },
    errorMessage: {
      type: String,
      default: null,
      maxlength: 500,
    },
  },
  {
    timestamps: true,
    collection: 'export_batches',
  }
);

exportBatchSchema.index({ status: 1, createdAt: -1 });
exportBatchSchema.index({ archiveStatus: 1, verificationStatus: 1 });

export const ExportBatch = mongoose.model<IExportBatch>('ExportBatch', exportBatchSchema);
