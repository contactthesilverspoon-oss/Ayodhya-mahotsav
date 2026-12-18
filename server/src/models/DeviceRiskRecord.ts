import mongoose, { Schema, type Document, type Types } from 'mongoose';
import type {
  VoteAnonymizerDecision,
  VoteGeoDecision,
  VoteRiskLevel,
} from './Vote.js';

export type DeviceRiskReviewStatus =
  | 'not_required'
  | 'pending_review'
  | 'approved'
  | 'rejected';

export interface IDeviceRiskRecord extends Document {
  installIdHash: string;
  signalHash: string | null;
  ipHash: string;
  googleSubHash: string | null;
  riskScore: number;
  riskLevel: VoteRiskLevel;
  riskSignals: string[];
  action: 'allow' | 'flag';
  reviewStatus: DeviceRiskReviewStatus;
  ipDistinctAccounts24h: number;
  ipDistinctAccountsLifetime: number;
  installDistinctAccounts24h: number;
  geoCountryCode: string | null;
  geoDecision: VoteGeoDecision | null;
  anonymizerDecision: VoteAnonymizerDecision | null;
  geoCheckedAt: Date | null;
  voterIdentityId: Types.ObjectId | null;
  influencerId: Types.ObjectId | null;
  expiresAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

const deviceRiskRecordSchema = new Schema<IDeviceRiskRecord>(
  {
    installIdHash: {
      type: String,
      required: true,
    },
    signalHash: {
      type: String,
      default: null,
    },
    ipHash: {
      type: String,
      required: true,
    },
    googleSubHash: {
      type: String,
      default: null,
    },
    riskScore: {
      type: Number,
      required: true,
      min: 0,
      max: 100,
    },
    riskLevel: {
      type: String,
      enum: ['normal', 'suspicious', 'high_risk', 'critical'],
      default: 'normal',
      required: true,
    },
    riskSignals: {
      type: [String],
      default: [],
      required: true,
    },
    action: {
      type: String,
      enum: ['allow', 'flag'],
      default: 'allow',
      required: true,
    },
    reviewStatus: {
      type: String,
      enum: ['not_required', 'pending_review', 'approved', 'rejected'],
      default: 'not_required',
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
    voterIdentityId: {
      type: Schema.Types.ObjectId,
      ref: 'VoterIdentity',
      default: null,
    },
    influencerId: {
      type: Schema.Types.ObjectId,
      ref: 'Influencer',
      default: null,
    },
    expiresAt: {
      type: Date,
      required: true,
    },
  },
  {
    timestamps: true,
    collection: 'device_risk_records',
  }
);

deviceRiskRecordSchema.index({ installIdHash: 1, createdAt: -1 });
deviceRiskRecordSchema.index({ signalHash: 1, createdAt: -1 });
deviceRiskRecordSchema.index({ ipHash: 1, createdAt: -1 });
deviceRiskRecordSchema.index({ ipHash: 1, googleSubHash: 1, createdAt: -1 });
deviceRiskRecordSchema.index({ installIdHash: 1, googleSubHash: 1, createdAt: -1 });
deviceRiskRecordSchema.index({ action: 1, createdAt: -1 });
deviceRiskRecordSchema.index({ riskLevel: 1, createdAt: -1 });
deviceRiskRecordSchema.index({ reviewStatus: 1, createdAt: -1 });
deviceRiskRecordSchema.index({ geoDecision: 1, createdAt: -1 });
deviceRiskRecordSchema.index({ anonymizerDecision: 1, createdAt: -1 });
deviceRiskRecordSchema.index({ riskScore: -1, createdAt: -1 });
deviceRiskRecordSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const DeviceRiskRecord = mongoose.model<IDeviceRiskRecord>(
  'DeviceRiskRecord',
  deviceRiskRecordSchema
);
