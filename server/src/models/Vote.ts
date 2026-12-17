import mongoose, { Schema, type Document, type Types } from 'mongoose';

export interface IVote extends Document {
  voterIdentityId: Types.ObjectId;
  googleSubHash: string;
  voterName: string;
  voterEmail: string;
  influencerId: Types.ObjectId;
  influencerNameSnapshot: string;
  deviceRecordId: Types.ObjectId | null;
  turnstileVerifiedAt: Date;
  exportBatchId: Types.ObjectId | null;
  votedAt: Date;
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
  },
  {
    timestamps: true,
    collection: 'votes',
  }
);

voteSchema.index({ influencerId: 1, votedAt: -1 });
voteSchema.index({ exportBatchId: 1, _id: 1 });
voteSchema.index({ votedAt: -1 });

export const Vote = mongoose.model<IVote>('Vote', voteSchema);
