import mongoose, { Schema, type Document, type Types } from 'mongoose';

export type EventVotingStatus = 'scheduled' | 'active' | 'paused' | 'closed';

export interface IEventConfiguration extends Document {
  key: 'primary';
  eventName: string;
  startAt: Date;
  endAt: Date;
  timezone: string;
  isPaused: boolean;
  pauseReason: string | null;
  pausedByAdminId: Types.ObjectId | null;
  pausedAt: Date | null;
  resumedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const eventConfigurationSchema = new Schema<IEventConfiguration>(
  {
    key: {
      type: String,
      enum: ['primary'],
      default: 'primary',
      required: true,
      unique: true,
    },
    eventName: {
      type: String,
      required: true,
      trim: true,
      maxlength: 120,
    },
    startAt: {
      type: Date,
      required: true,
    },
    endAt: {
      type: Date,
      required: true,
    },
    timezone: {
      type: String,
      required: true,
      default: 'Asia/Kolkata',
    },
    isPaused: {
      type: Boolean,
      default: false,
      required: true,
    },
    pauseReason: {
      type: String,
      default: null,
      trim: true,
      maxlength: 300,
    },
    pausedByAdminId: {
      type: Schema.Types.ObjectId,
      ref: 'Admin',
      default: null,
    },
    pausedAt: {
      type: Date,
      default: null,
    },
    resumedAt: {
      type: Date,
      default: null,
    },
  },
  {
    timestamps: true,
    collection: 'event_configurations',
  }
);

export const EventConfiguration = mongoose.model<IEventConfiguration>(
  'EventConfiguration',
  eventConfigurationSchema
);
