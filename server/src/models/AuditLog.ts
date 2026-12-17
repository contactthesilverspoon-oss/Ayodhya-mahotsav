import mongoose, { Schema, type Document } from 'mongoose';

export type AuditActorRole = 'admin' | 'mediator' | 'creator' | 'voter' | 'system';
export type AuditOutcome = 'success' | 'failure' | 'blocked' | 'flagged';

export interface IAuditLog extends Document {
  actorId: string | null;
  actorRole: AuditActorRole;
  action: string;
  targetType: string | null;
  targetId: string | null;
  outcome: AuditOutcome;
  metadata: Record<string, unknown>;
  ipHash: string | null;
  createdAt: Date;
}

const auditLogSchema = new Schema<IAuditLog>(
  {
    actorId: {
      type: String,
      default: null,
    },
    actorRole: {
      type: String,
      enum: ['admin', 'mediator', 'creator', 'voter', 'system'],
      required: true,
    },
    action: {
      type: String,
      required: true,
      trim: true,
      maxlength: 80,
    },
    targetType: {
      type: String,
      default: null,
      trim: true,
      maxlength: 60,
    },
    targetId: {
      type: String,
      default: null,
      trim: true,
      maxlength: 120,
    },
    outcome: {
      type: String,
      enum: ['success', 'failure', 'blocked', 'flagged'],
      required: true,
    },
    metadata: {
      type: Schema.Types.Mixed,
      default: {},
    },
    ipHash: {
      type: String,
      default: null,
    },
    createdAt: {
      type: Date,
      default: Date.now,
      required: true,
    },
  },
  {
    timestamps: false,
    collection: 'audit_logs',
  }
);

auditLogSchema.index({ action: 1, createdAt: -1 });
auditLogSchema.index({ actorRole: 1, actorId: 1, createdAt: -1 });
auditLogSchema.index({ createdAt: -1 });

export const AuditLog = mongoose.model<IAuditLog>('AuditLog', auditLogSchema);
