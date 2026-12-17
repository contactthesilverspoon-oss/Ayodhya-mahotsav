import mongoose, { Schema, type Document, type Types } from 'mongoose';

/**
 * Permanent voter identity ledger.
 * Preserved even if raw vote batches are archived, ensuring one Google account (`sub`)
 * can never cast a second vote during the event.
 */
export interface IVoterIdentity extends Document {
  googleSubHash: string;
  emailHash: string;
  hasVoted: boolean;
  votedAt: Date;
  voteId: Types.ObjectId;
  deviceRiskScore: number;
  createdAt: Date;
  updatedAt: Date;
}

const voterIdentitySchema = new Schema<IVoterIdentity>(
  {
    googleSubHash: {
      type: String,
      required: true,
      unique: true,
    },
    emailHash: {
      type: String,
      required: true,
    },
    hasVoted: {
      type: Boolean,
      default: true,
      required: true,
    },
    votedAt: {
      type: Date,
      required: true,
    },
    voteId: {
      type: Schema.Types.ObjectId,
      ref: 'Vote',
      required: true,
      unique: true,
    },
    deviceRiskScore: {
      type: Number,
      default: 0,
      min: 0,
      max: 100,
      required: true,
    },
  },
  {
    timestamps: true,
    collection: 'voter_identities',
  }
);

voterIdentitySchema.index({ emailHash: 1 });

export const VoterIdentity = mongoose.model<IVoterIdentity>(
  'VoterIdentity',
  voterIdentitySchema
);
