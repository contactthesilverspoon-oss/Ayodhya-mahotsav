import {
  AuditLog,
  type AuditActorRole,
  type AuditOutcome,
} from '../models/AuditLog.js';
import { logEvent, sanitizeMetadata } from '../utils/logger.js';

export interface RecordAuditParams {
  actorId?: string | null;
  actorRole: AuditActorRole;
  action: string;
  targetType?: string | null;
  targetId?: string | null;
  outcome: AuditOutcome;
  metadata?: Record<string, unknown>;
  ipHash?: string | null;
}

export async function recordAuditLog(params: RecordAuditParams): Promise<void> {
  const safeMetadata = sanitizeMetadata(params.metadata);

  try {
    await AuditLog.create({
      actorId: params.actorId ?? null,
      actorRole: params.actorRole,
      action: params.action,
      targetType: params.targetType ?? null,
      targetId: params.targetId ?? null,
      outcome: params.outcome,
      metadata: safeMetadata,
      ipHash: params.ipHash ?? null,
      createdAt: new Date(),
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unknown error';
    logEvent('error', 'AUDIT_LOG_WRITE_FAILED', {
      action: params.action,
      error: message,
    });
  }
}
