import mongoose, { type ClientSession } from 'mongoose';

export function isDuplicateKeyError(err: unknown): boolean {
  if (!err || typeof err !== 'object') {
    return false;
  }
  const code = (err as { code?: unknown }).code;
  return code === 11000 || code === 11001;
}

export function isWriteConflictError(err: unknown): boolean {
  if (!err || typeof err !== 'object') {
    return false;
  }
  const anyErr = err as {
    code?: unknown;
    codeName?: unknown;
    errorLabels?: unknown;
  };
  const labels = Array.isArray(anyErr.errorLabels) ? anyErr.errorLabels : [];
  return (
    anyErr.code === 112 ||
    anyErr.codeName === 'WriteConflict' ||
    labels.includes('TransientTransactionError')
  );
}

/**
 * Executes work inside a MongoDB ACID transaction when connected to a replica set
 * (MongoDB Atlas / MongoMemoryReplSet).
 */
export async function runInTransaction<T>(
  work: (session: ClientSession) => Promise<T>
): Promise<T> {
  const session = await mongoose.startSession();
  try {
    let result!: T;
    await session.withTransaction(async () => {
      result = await work(session);
    });
    return result;
  } finally {
    await session.endSession();
  }
}
