import mongoose, { Schema, type Document } from 'mongoose';
import type { EncryptedPiiEnvelope } from '../utils/crypto.js';
import type { VoteAnonymizerDecision, VoteGeoDecision } from './Vote.js';

export interface VoterPiiPayload {
  fullName: string;
  verifiedEmail: string;
  age: number;
  residentialAddress: string;
  phone: string;
}

export interface IVoterProfile extends Document {
  googleSubHash: string;
  emailHash: string;
  phoneHash: string;
  encryptedPii: EncryptedPiiEnvelope;
  geoCountryCode: string | null;
  geoDecision: VoteGeoDecision | null;
  anonymizerDecision: VoteAnonymizerDecision | null;
  geoCheckedAt: Date | null;
  ipHash: string | null;
  submittedAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

const encryptedPiiSchema = new Schema<EncryptedPiiEnvelope>(
  {
    v: { type: Number, required: true, default: 1 },
    iv: { type: String, required: true },
    tag: { type: String, required: true },
    data: { type: String, required: true },
  },
  { _id: false }
);

const voterProfileSchema = new Schema<IVoterProfile>(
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
    phoneHash: {
      type: String,
      required: true,
    },
    encryptedPii: {
      type: encryptedPiiSchema,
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
    ipHash: {
      type: String,
      default: null,
    },
    submittedAt: {
      type: Date,
      default: Date.now,
      required: true,
    },
  },
  {
    timestamps: true,
    collection: 'voter_profiles',
  }
);

voterProfileSchema.index({ emailHash: 1 });
voterProfileSchema.index({ phoneHash: 1 });
voterProfileSchema.index({ submittedAt: -1 });

export const VoterProfile = mongoose.model<IVoterProfile>(
  'VoterProfile',
  voterProfileSchema
);
