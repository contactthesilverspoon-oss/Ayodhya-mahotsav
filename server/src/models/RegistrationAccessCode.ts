import mongoose, { Schema, type Document, type Types } from 'mongoose';

export type AccessCodeStatus = 'active' | 'redeemed' | 'revoked';

export interface IRegistrationAccessCode extends Document {
  label: string;
  codeHash: string;
  codeLast4: string;
  status: AccessCodeStatus;
  issuedById: Types.ObjectId;
  issuedByRole: 'admin' | 'mediator';
  expiresAt: Date;
  redeemedAt: Date | null;
  redeemedByInfluencerId: Types.ObjectId | null;
  revokedAt: Date | null;
  revokedById: Types.ObjectId | null;
  revokedByRole: 'admin' | 'mediator' | null;
  notes: string | null;
  deletedAt: Date | null;
  deletedByAdminId: Types.ObjectId | null;
  deleteReason: string | null;
  createdAt: Date;
  updatedAt: Date;
}

const registrationAccessCodeSchema = new Schema<IRegistrationAccessCode>(
  {
    label: {
      type: String,
      required: true,
      trim: true,
      maxlength: 140,
    },
    codeHash: {
      type: String,
      required: true,
      unique: true,
      select: false,
    },
    codeLast4: {
      type: String,
      required: true,
      length: 4,
    },
    status: {
      type: String,
      enum: ['active', 'redeemed', 'revoked'],
      default: 'active',
      required: true,
    },
    issuedById: {
      type: Schema.Types.ObjectId,
      required: true,
    },
    issuedByRole: {
      type: String,
      enum: ['admin', 'mediator'],
      required: true,
    },
    expiresAt: {
      type: Date,
      required: true,
    },
    redeemedAt: {
      type: Date,
      default: null,
    },
    redeemedByInfluencerId: {
      type: Schema.Types.ObjectId,
      ref: 'Influencer',
      default: null,
    },
    revokedAt: {
      type: Date,
      default: null,
    },
    revokedById: {
      type: Schema.Types.ObjectId,
      default: null,
    },
    revokedByRole: {
      type: String,
      enum: ['admin', 'mediator'],
      default: null,
    },
    notes: {
      type: String,
      default: null,
      trim: true,
      maxlength: 500,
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
    collection: 'registration_access_codes',
  }
);

registrationAccessCodeSchema.index({ status: 1, expiresAt: 1 });
registrationAccessCodeSchema.index({ issuedById: 1, createdAt: -1 });
registrationAccessCodeSchema.index({ deletedAt: 1 });

export const RegistrationAccessCode = mongoose.model<IRegistrationAccessCode>(
  'RegistrationAccessCode',
  registrationAccessCodeSchema
);
