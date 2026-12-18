import type { AppEnv } from '../config/env.js';
import { AppError } from '../middleware/errorHandler.js';
import {
  EventConfiguration,
  type EventVotingStatus,
  type IEventConfiguration,
} from '../models/EventConfiguration.js';
import { recordAuditLog } from './audit.service.js';

export function resolveEventVotingStatus(
  config: Pick<IEventConfiguration, 'startAt' | 'endAt' | 'isPaused'>,
  now: Date = new Date()
): EventVotingStatus {
  const nowMs = now.getTime();
  if (nowMs < config.startAt.getTime()) {
    return 'scheduled';
  }
  if (nowMs > config.endAt.getTime()) {
    return 'closed';
  }
  if (config.isPaused) {
    return 'paused';
  }
  return 'active';
}

const EVENT_CACHE_TTL_MS = 5000;
let cachedEventConfig: {
  doc: {
    _id: unknown;
    eventName: string;
    startAt: Date;
    endAt: Date;
    timezone: string;
    isPaused: boolean;
    pauseReason: string | null;
  };
  expiresAtMs: number;
} | null = null;

export function clearEventConfigCache(): void {
  cachedEventConfig = null;
}

export async function getOrCreateEventConfig(
  env: AppEnv
): Promise<Pick<IEventConfiguration, 'eventName' | 'startAt' | 'endAt' | 'timezone' | 'isPaused' | 'pauseReason'>> {
  const nowMs = Date.now();
  if (env.nodeEnv !== 'test' && cachedEventConfig && cachedEventConfig.expiresAtMs > nowMs) {
    return cachedEventConfig.doc;
  }

  let doc = await EventConfiguration.findOne({ key: 'primary' })
    .select('eventName startAt endAt timezone isPaused pauseReason')
    .lean();

  if (!doc) {
    doc = await EventConfiguration.findOneAndUpdate(
      { key: 'primary' },
      {
        $setOnInsert: {
          key: 'primary',
          eventName: env.eventDefaults.eventName,
          startAt: env.eventDefaults.startAt,
          endAt: env.eventDefaults.endAt,
          timezone: env.eventDefaults.timezone,
          isPaused: false,
        },
      },
      { upsert: true, returnDocument: 'after' }
    )
      .select('eventName startAt endAt timezone isPaused pauseReason')
      .lean();
  }

  if (!doc) {
    throw new AppError('Failed to initialize event configuration.', 500, 'EVENT_CONFIG_ERROR');
  }

  if (env.nodeEnv !== 'test') {
    cachedEventConfig = {
      doc,
      expiresAtMs: nowMs + EVENT_CACHE_TTL_MS,
    };
  }
  return doc;
}

export async function getEventStatusSnapshot(env: AppEnv, now: Date = new Date()) {
  const config = await getOrCreateEventConfig(env);
  const votingStatus = resolveEventVotingStatus(config, now);

  return {
    eventName: config.eventName,
    startAt: config.startAt.toISOString(),
    endAt: config.endAt.toISOString(),
    timezone: config.timezone,
    isPaused: config.isPaused,
    pauseReason: votingStatus === 'paused' ? config.pauseReason : null,
    votingStatus,
    serverTime: now.toISOString(),
  };
}

export async function assertVotingOpen(
  env: AppEnv,
  now: Date = new Date()
): Promise<
  Pick<
    IEventConfiguration,
    'eventName' | 'startAt' | 'endAt' | 'timezone' | 'isPaused' | 'pauseReason'
  >
> {
  const config = await getOrCreateEventConfig(env);
  const status = resolveEventVotingStatus(config, now);

  if (status === 'scheduled') {
    throw new AppError(
      'Voting has not started yet.',
      403,
      'EVENT_NOT_STARTED'
    );
  }
  if (status === 'paused') {
    throw new AppError(
      'Voting is currently paused by the event administrator.',
      403,
      'EVENT_PAUSED'
    );
  }
  if (status === 'closed') {
    throw new AppError(
      'Voting for Ayodhya Mahotsav has closed.',
      403,
      'EVENT_CLOSED'
    );
  }

  return config;
}

export async function pauseVoting(
  env: AppEnv,
  adminId: string,
  reason: string | null,
  ipHash: string | null
): Promise<IEventConfiguration> {
  await getOrCreateEventConfig(env);
  const updated = await EventConfiguration.findOneAndUpdate(
    { key: 'primary' },
    {
      $set: {
        isPaused: true,
        pauseReason: reason,
        pausedByAdminId: adminId,
        pausedAt: new Date(),
      },
    },
    { returnDocument: 'after' }
  );

  if (!updated) {
    throw new AppError('Event configuration not found.', 404, 'EVENT_CONFIG_NOT_FOUND');
  }

  clearEventConfigCache();

  await recordAuditLog({
    actorId: adminId,
    actorRole: 'admin',
    action: 'EVENT_PAUSED',
    targetType: 'EventConfiguration',
    targetId: updated._id.toString(),
    outcome: 'success',
    metadata: { reason: reason ?? 'Paused by administrator' },
    ipHash,
  });

  return updated;
}

export async function resumeVoting(
  env: AppEnv,
  adminId: string,
  ipHash: string | null
): Promise<IEventConfiguration> {
  await getOrCreateEventConfig(env);
  const updated = await EventConfiguration.findOneAndUpdate(
    { key: 'primary' },
    {
      $set: {
        isPaused: false,
        pauseReason: null,
        resumedAt: new Date(),
      },
    },
    { returnDocument: 'after' }
  );

  if (!updated) {
    throw new AppError('Event configuration not found.', 404, 'EVENT_CONFIG_NOT_FOUND');
  }

  clearEventConfigCache();

  await recordAuditLog({
    actorId: adminId,
    actorRole: 'admin',
    action: 'EVENT_RESUMED',
    targetType: 'EventConfiguration',
    targetId: updated._id.toString(),
    outcome: 'success',
    ipHash,
  });

  return updated;
}
