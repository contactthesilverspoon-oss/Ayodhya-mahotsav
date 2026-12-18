import mongoose, { type ConnectOptions } from 'mongoose';

export type DatabaseStatus =
  | 'unconfigured'
  | 'disconnected'
  | 'connected'
  | 'connecting'
  | 'disconnecting';

export interface DatabaseHealth {
  status: DatabaseStatus;
  readyState: number;
}

let isUriConfigured = false;
let listenersAttached = false;

// Prevent Mongoose filter operator injection across all queries.
mongoose.set('strictQuery', true);
mongoose.set('sanitizeFilter', true);

function attachConnectionListeners(): void {
  if (listenersAttached) {
    return;
  }

  const connection = mongoose.connection;

  connection.on('connected', () => {
    console.info('[db] MongoDB connection established');
  });

  connection.on('disconnected', () => {
    console.warn('[db] MongoDB disconnected');
  });

  connection.on('error', (err: unknown) => {
    // Log only error name/message to ensure connection URI or credentials never leak.
    if (err instanceof Error) {
      console.error(`[db] MongoDB error (${err.name}): ${err.message}`);
    } else {
      console.error('[db] MongoDB error: Unknown connection error');
    }
  });

  listenersAttached = true;
}

export async function connectDatabase(
  mongodbUri: string | undefined,
  dbName: string
): Promise<DatabaseHealth> {
  if (!mongodbUri) {
    isUriConfigured = false;
    console.warn(
      '[db] MONGODB_URI is not set. Server is running without database connectivity; /api/health will report degraded (503).'
    );
    return getDatabaseHealth();
  }

  isUriConfigured = true;
  attachConnectionListeners();

  const connectOptions: ConnectOptions = {
    dbName,
    serverSelectionTimeoutMS: 5000,
    maxPoolSize: 50,
    minPoolSize: 5,
  };

  try {
    await mongoose.connect(mongodbUri, connectOptions);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unknown connection failure';
    console.error(`[db] Initial MongoDB connection failed: ${message}`);
  }

  return getDatabaseHealth();
}

export function getDatabaseHealth(): DatabaseHealth {
  const readyState = mongoose.connection.readyState;

  if (!isUriConfigured && readyState === 0) {
    return {
      status: 'unconfigured',
      readyState,
    };
  }

  const stateMap: Record<number, DatabaseStatus> = {
    0: 'disconnected',
    1: 'connected',
    2: 'connecting',
    3: 'disconnecting',
  };

  return {
    status: stateMap[readyState] ?? 'disconnected',
    readyState,
  };
}

export async function disconnectDatabase(): Promise<void> {
  if (mongoose.connection.readyState !== 0) {
    await mongoose.connection.close();
  }
}
