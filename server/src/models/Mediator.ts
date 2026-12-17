import mongoose, { Schema, type Document, type Types } from 'mongoose';

export interface IMediator extends Document {
  email: string;
  name: string;
  phone: string | null;
  passwordHash: string;
  role: 'mediator';
  isActive: boolean;
  tokenVersion: number;
  failedLoginAttempts: number;
  lockedUntil: Date | null;
  createdByAdminId: Types.ObjectId;
  lastLoginAt: Date | null;
  deletedAt: Date | null;
  deletedByAdminId: Types.ObjectId | null;
  deleteReason: string | null;
  createdAt: Date;
  updatedAt: Date;
}

const mediatorSchema = new Schema<IMediator>(
  {
    email: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true,
      maxlength: 254,
    },
    name: {
      type: String,
      required: true,
      trim: true,
      maxlength: 120,
    },
    phone: {
      type: String,
      default: null,
      trim: true,
      maxlength: 24,
    },
    passwordHash: {
      type: String,
      required: true,
      select: false,
    },
    role: {
      type: String,
      enum: ['mediator'],
      default: 'mediator',
      required: true,
    },
    isActive: {
      type: Boolean,
      default: true,
      required: true,
    },
    tokenVersion: {
      type: Number,
      default: 0,
      required: true,
    },
    failedLoginAttempts: {
      type: Number,
      default: 0,
      required: true,
    },
    lockedUntil: {
      type: Date,
      default: null,
    },
    createdByAdminId: {
      type: Schema.Types.ObjectId,
      ref: 'Admin',
      required: true,
    },
    lastLoginAt: {
      type: Date,
      default: null,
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
    collection: 'mediators',
  }
);

mediatorSchema.index({ isActive: 1 });
mediatorSchema.index({ createdByAdminId: 1 });
mediatorSchema.index({ deletedAt: 1 });

export const Mediator = mongoose.model<IMediator>('Mediator', mediatorSchema);
