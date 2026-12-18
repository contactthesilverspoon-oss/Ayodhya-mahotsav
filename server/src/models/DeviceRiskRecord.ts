import mongoose, { Schema, type Document, type Types } from 'mongoose';

export interface IDeviceRiskRecord extends Document {
  installIdHash: string;
  signalHash: string | null;
  ipHash: string;
  riskScore: number;
  riskSignals: string[];
  action: 'allow' | 'flag';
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
    riskScore: {
      type: Number,
      required: true,
      min: 0,
      max: 100,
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
deviceRiskRecordSchema.index({ action: 1, createdAt: -1 });
deviceRiskRecordSchema.index({ riskScore: -1, createdAt: -1 });
deviceRiskRecordSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const DeviceRiskRecord = mongoose.model<IDeviceRiskRecord>(
  'DeviceRiskRecord',
  deviceRiskRecordSchema
);
