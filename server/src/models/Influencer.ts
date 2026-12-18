import mongoose, { Schema, type Document, type Types } from 'mongoose';
import {
  ALL_PARTICIPANT_CATEGORIES,
  UNASSIGNED_AWARD_CATEGORY,
  type ParticipantAwardCategory,
} from '../constants/awards.js';

export type ApprovalStatus = 'pending' | 'approved' | 'rejected';
export type RegistrationSource = 'direct' | 'code';

export interface IInfluencer extends Document {
  fullName: string;
  slug: string;
  awardCategory: ParticipantAwardCategory;
  profilePhotoUrl: string;
  profilePhotoPublicId: string | null;
  instagramUrl: string;
  email: string;
  phone: string;
  bio: string | null;
  registrationCodeId?: Types.ObjectId | null;
  registrationSource: RegistrationSource;
  approvalStatus: ApprovalStatus;
  rejectionReason: string | null;
  reviewedById: Types.ObjectId | null;
  reviewedByRole: 'admin' | 'mediator' | null;
  reviewedAt: Date | null;
  isActive: boolean;
  publicLinkActive: boolean;
  voteCount: number;
  deletedAt: Date | null;
  deletedByAdminId: Types.ObjectId | null;
  deleteReason: string | null;
  createdAt: Date;
  updatedAt: Date;
}

const influencerSchema = new Schema<IInfluencer>(
  {
    fullName: {
      type: String,
      required: true,
      trim: true,
      maxlength: 120,
    },
    slug: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true,
      maxlength: 80,
    },
    awardCategory: {
      type: String,
      enum: ALL_PARTICIPANT_CATEGORIES,
      default: UNASSIGNED_AWARD_CATEGORY,
      required: true,
    },
    profilePhotoUrl: {
      type: String,
      required: true,
      trim: true,
      maxlength: 512,
    },
    profilePhotoPublicId: {
      type: String,
      default: null,
      trim: true,
      maxlength: 256,
    },
    instagramUrl: {
      type: String,
      required: true,
      trim: true,
      maxlength: 300,
    },
    email: {
      type: String,
      required: true,
      lowercase: true,
      trim: true,
      maxlength: 254,
    },
    phone: {
      type: String,
      required: true,
      trim: true,
      maxlength: 24,
    },
    bio: {
      type: String,
      default: null,
      trim: true,
      maxlength: 500,
    },
    registrationCodeId: {
      type: Schema.Types.ObjectId,
      ref: 'RegistrationAccessCode',
      default: null,
    },
    registrationSource: {
      type: String,
      enum: ['direct', 'code'],
      default: 'direct',
      required: true,
    },
    approvalStatus: {
      type: String,
      enum: ['pending', 'approved', 'rejected'],
      default: 'pending',
      required: true,
    },
    rejectionReason: {
      type: String,
      default: null,
      trim: true,
      maxlength: 500,
    },
    reviewedById: {
      type: Schema.Types.ObjectId,
      default: null,
    },
    reviewedByRole: {
      type: String,
      enum: ['admin', 'mediator'],
      default: null,
    },
    reviewedAt: {
      type: Date,
      default: null,
    },
    isActive: {
      type: Boolean,
      default: true,
      required: true,
    },
    publicLinkActive: {
      type: Boolean,
      default: false,
      required: true,
    },
    voteCount: {
      type: Number,
      default: 0,
      min: 0,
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
    collection: 'influencers',
  }
);

influencerSchema.index(
  { registrationCodeId: 1 },
  {
    unique: true,
    partialFilterExpression: { registrationCodeId: { $type: 'objectId' } },
  }
);
influencerSchema.index({ approvalStatus: 1, isActive: 1, publicLinkActive: 1 });
influencerSchema.index({ awardCategory: 1, approvalStatus: 1, isActive: 1, deletedAt: 1 });
influencerSchema.index({ awardCategory: 1, deletedAt: 1, voteCount: -1 });
influencerSchema.index({ email: 1 });
influencerSchema.index({ createdAt: -1 });
influencerSchema.index({ deletedAt: 1 });

export const Influencer = mongoose.model<IInfluencer>('Influencer', influencerSchema);
