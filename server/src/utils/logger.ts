const SENSITIVE_KEY_PATTERN =
  /pass|secret|token|cookie|authorization|codehash|plaincode|accesscode|sub|signature|csrf|encryptedpii|voterphone|voteraddress|voterage|residentialaddress|verifiedemail/i;

const LOG_EXTRA_PII_KEY_PATTERN =
  /pass|secret|token|cookie|authorization|codehash|plaincode|accesscode|sub|signature|csrf|encryptedpii|email|phone|address|residential|age|fullname|votername/i;

function redactValue(
  value: unknown,
  pattern: RegExp = SENSITIVE_KEY_PATTERN,
  depth = 0
): unknown {
  if (depth > 5) {
    return '[TRUNCATED]';
  }
  if (value === null || value === undefined) {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactValue(item, pattern, depth + 1));
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      if (pattern.test(key)) {
        out[key] = '[REDACTED]';
      } else {
        out[key] = redactValue(val, pattern, depth + 1);
      }
    }
    return out;
  }
  return value;
}

export type LogLevel = 'info' | 'warn' | 'error';

export function logEvent(
  level: LogLevel,
  event: string,
  details?: Record<string, unknown>
): void {
  const entry = {
    ts: new Date().toISOString(),
    level,
    service: 'ayodhya-mahotsav-api',
    event,
    ...(details ? { details: redactValue(details, LOG_EXTRA_PII_KEY_PATTERN) } : {}),
  };

  const line = JSON.stringify(entry);
  if (level === 'error') {
    console.error(line);
  } else if (level === 'warn') {
    console.warn(line);
  } else {
    console.info(line);
  }
}

export function sanitizeMetadata(
  input?: Record<string, unknown>
): Record<string, unknown> {
  if (!input) {
    return {};
  }
  return redactValue(input) as Record<string, unknown>;
}
