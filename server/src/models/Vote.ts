import mongoose, { Schema, type Document, type Types } from 'mongoose';

export type VoteReviewStatus = 'approved' | 'pending_review' | 'rejected';
export type VoteRiskLevel = 'normal' | 'suspicious' | 'high_risk' | 'critical';
export type VoteGeoDecision = 'allowed_in' | 'blocked_non_in' | 'blocked_unverified';
export type VoteAnonymizerDecision = 'clear' | 'detected' | 'unavailable';

export interface IVote extends Document {
  voterIdentityId: Types.ObjectId;
  voterProfileId: Types.ObjectId | null;
  googleSubHash: string;
  voterName: string;
  voterEmail: string;
  influencerId: Types.ObjectId;
  influencerNameSnapshot: string;
  deviceRecordId: Types.ObjectId | null;
  ipHash: string | null;
  installIdHash: string | null;
  riskLevel: VoteRiskLevel;
  riskScore: number;
  riskSignals: string[];
  ipDistinctAccounts24h: number;
  ipDistinctAccountsLifetime: number;
  installDistinctAccounts24h: number;
  geoCountryCode: string | null;
  geoDecision: VoteGeoDecision | null;
  anonymizerDecision: VoteAnonymizerDecision | null;
  geoCheckedAt: Date | null;
  reviewStatus: VoteReviewStatus;
  reviewedByAdminId: Types.ObjectId | null;
  reviewedAt: Date | null;
  reviewReason: string | null;
  turnstileVerifiedAt: Date;
  exportBatchId: Types.ObjectId | null;
  votedAt: Date;
  deletedAt: Date | null;
  deletedByAdminId: Types.ObjectId | null;
  deleteReason: string | null;
  createdAt: Date;
  updatedAt: Date;
}

const voteSchema = new Schema<IVote>(
  {
    voterIdentityId: {
      type: Schema.Types.ObjectId,
      ref: 'VoterIdentity',
      required: true,
      unique: true,
    },
    voterProfileId: {
      type: Schema.Types.ObjectId,
      ref: 'VoterProfile',
      default: null,
    },
    googleSubHash: {
      type: String,
      required: true,
      unique: true,
    },
    voterName: {
      type: String,
      required: true,
      trim: true,
      maxlength: 160,
    },
    voterEmail: {
      type: String,
      required: true,
      lowercase: true,
      trim: true,
      maxlength: 254,
    },
    influencerId: {
      type: Schema.Types.ObjectId,
      ref: 'Influencer',
      required: true,
    },
    influencerNameSnapshot: {
      type: String,
      required: true,
      trim: true,
      maxlength: 120,
    },
    deviceRecordId: {
      type: Schema.Types.ObjectId,
      ref: 'DeviceRiskRecord',
      default: null,
    },
    ipHash: {
      type: String,
      default: null,
    },
    installIdHash: {
      type: String,
      default: null,
    },
    riskLevel: {
      type: String,
      enum: ['normal', 'suspicious', 'high_risk', 'critical'],
      default: 'normal',
      required: true,
    },
    riskScore: {
      type: Number,
      default: 0,
      min: 0,
      max: 100,
      required: true,
    },
    riskSignals: {
      type: [String],
      default: [],
      required: true,
    },
    ipDistinctAccounts24h: {
      type: Number,
      default: 1,
      min: 1,
      required: true,
    },
    ipDistinctAccountsLifetime: {
      type: Number,
      default: 1,
      min: 1,
      required: true,
    },
    installDistinctAccounts24h: {
      type: Number,
      default: 1,
      min: 1,
      required: true,
    },
    geoCountryCode: {
      type: String,
      default: null,
      trim: true,
      uppercase: true,
      maxlength: 8,
    },
    geoDecision: {
      type: String,
      enum: ['allowed_in', 'blocked_non_in', 'blocked_unverified'],
      default: null,
    },
    anonymizerDecision: {
      type: String,
      enum: ['clear', 'detected', 'unavailable'],
      default: null,
    },
    geoCheckedAt: {
      type: Date,
      default: null,
    },
    reviewStatus: {
      type: String,
      enum: ['approved', 'pending_review', 'rejected'],
      default: 'approved',
      required: true,
    },
    reviewedByAdminId: {
      type: Schema.Types.ObjectId,
      ref: 'Admin',
      default: null,
    },
    reviewedAt: {
      type: Date,
      default: null,
    },
    reviewReason: {
      type: String,
      default: null,
      trim: true,
      maxlength: 500,
    },
    turnstileVerifiedAt: {
      type: Date,
      required: true,
    },
    exportBatchId: {
      type: Schema.Types.ObjectId,
      ref: 'ExportBatch',
      default: null,
    },
    votedAt: {
      type: Date,
      default: Date.now,
      required: true,
    },
    deletedAt: {
      type: Date,
      default: null,
    },
    deletedByAdminId: {
      type: Schema.Types.ObjectId,
      ref: 'Admin',
      default: null,
    },
    deleteReason: {
      type: String,
      default: null,
      trim: true,
      maxlength: 300,
    },
  },
  {
    timestamps: true,
    collection: 'votes',
  }
);

voteSchema.index({ influencerId: 1, votedAt: -1 });
voteSchema.index({ exportBatchId: 1, _id: 1 });
voteSchema.index({ votedAt: -1 });
voteSchema.index({ deletedAt: 1 });
voteSchema.index({ deletedAt: 1, votedAt: -1 });
voteSchema.index({ deletedAt: 1, exportBatchId: 1, _id: 1 });
voteSchema.index({ deletedAt: 1, influencerId: 1, votedAt: -1 });
voteSchema.index({ ipHash: 1, deletedAt: 1, votedAt: -1 });
voteSchema.index({ installIdHash: 1, deletedAt: 1, votedAt: -1 });
voteSchema.index({ reviewStatus: 1, deletedAt: 1, votedAt: -1 });
voteSchema.index({ riskLevel: 1, deletedAt: 1, votedAt: -1 });
voteSchema.index({ geoDecision: 1, deletedAt: 1, votedAt: -1 });
voteSchema.index({ anonymizerDecision: 1, deletedAt: 1, votedAt: -1 });
voteSchema.index({ deletedAt: 1, reviewStatus: 1, influencerId: 1, votedAt: -1 });

export const Vote = mongoose.model<IVote>('Vote', voteSchema);
