import fs from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { Reader, type ReaderModel } from '@maxmind/geoip2-node';
import type { AppEnv } from '../config/env.js';
import { isPublicRoutableIp, normalizeIpAddress } from '../utils/crypto.js';

export type GeoDecision = 'allowed_in' | 'blocked_non_in' | 'blocked_unverified';
export type GeoLookupStatus =
  | 'resolved'
  | 'non_public'
  | 'invalid'
  | 'unresolved'
  | 'unavailable';

export interface GeoCountryResult {
  status: GeoLookupStatus;
  countryCode: string | null;
  decision: GeoDecision;
  checkedAt: Date;
  reason: string;
}

export interface GeoCountryVerifier {
  isAvailable(): Promise<boolean>;
  verifyCountry(rawIp: string, now?: Date): Promise<GeoCountryResult>;
}

export type AnonymizerDecision = 'clear' | 'detected' | 'unavailable';
export type AnonymizerCategory =
  | 'vpn'
  | 'tor'
  | 'proxy'
  | 'hosting'
  | 'anonymizer';

export interface AnonymizerCheckResult {
  status: AnonymizerDecision;
  isAnonymizer: boolean;
  categories: AnonymizerCategory[];
  provider: string;
  checkedAt: Date;
}

export interface AnonymizerDetector {
  isAvailable(): Promise<boolean>;
  detect(rawIp: string, now?: Date): Promise<AnonymizerCheckResult>;
}

export interface VoterGeoPrivacyEvaluation {
  allowed: boolean;
  httpStatus: 200 | 403 | 503;
  errorCode:
    | 'OK'
    | 'VOTING_COUNTRY_NOT_ALLOWED'
    | 'VOTING_ANONYMIZER_NOT_ALLOWED'
    | 'VOTING_LOCATION_UNVERIFIED';
  voterMessage: string;
  geo: GeoCountryResult;
  anonymizer: AnonymizerCheckResult;
}

interface CachedMmdbReader {
  dbPath: string;
  mtimeMs: number;
  size: number;
  reader: ReaderModel;
}

class FileCachedMmdbHandle {
  private cache: CachedMmdbReader | null = null;
  private pendingLoad: Promise<ReaderModel | null> | null = null;

  constructor(private readonly dbPath: string) {}

  async getReader(): Promise<ReaderModel | null> {
    if (!this.dbPath) {
      return null;
    }

    let stat;
    try {
      stat = await fs.stat(this.dbPath);
      if (!stat.isFile() || stat.size === 0) {
        this.cache = null;
        return null;
      }
    } catch {
      this.cache = null;
      return null;
    }

    if (
      this.cache &&
      this.cache.dbPath === this.dbPath &&
      this.cache.mtimeMs === stat.mtimeMs &&
      this.cache.size === stat.size
    ) {
      return this.cache.reader;
    }

    if (!this.pendingLoad) {
      this.pendingLoad = (async () => {
        try {
          const freshStat = await fs.stat(this.dbPath);
          const reader = await Reader.open(this.dbPath);
          this.cache = {
            dbPath: this.dbPath,
            mtimeMs: freshStat.mtimeMs,
            size: freshStat.size,
            reader,
          };
          return reader;
        } catch {
          this.cache = null;
          return null;
        } finally {
          this.pendingLoad = null;
        }
      })();
    }

    return this.pendingLoad;
  }
}

export class MaxMindGeoLite2CountryVerifier implements GeoCountryVerifier {
  private readonly handle: FileCachedMmdbHandle;

  constructor(dbPath: string) {
    this.handle = new FileCachedMmdbHandle(dbPath);
  }

  async isAvailable(): Promise<boolean> {
    const reader = await this.handle.getReader();
    return reader !== null;
  }

  async verifyCountry(rawIp: string, now = new Date()): Promise<GeoCountryResult> {
    const normalized = normalizeIpAddress(rawIp);
    if (normalized === 'unknown' || net.isIP(normalized) === 0) {
      return {
        status: 'invalid',
        countryCode: null,
        decision: 'blocked_unverified',
        checkedAt: now,
        reason: 'missing_or_invalid_ip',
      };
    }

    if (!isPublicRoutableIp(normalized)) {
      return {
        status: 'non_public',
        countryCode: null,
        decision: 'blocked_unverified',
        checkedAt: now,
        reason: 'non_public_ip',
      };
    }

    const reader = await this.handle.getReader();
    if (!reader) {
      return {
        status: 'unavailable',
        countryCode: null,
        decision: 'blocked_unverified',
        checkedAt: now,
        reason: 'geo_database_unavailable',
      };
    }

    try {
      const response = reader.country(normalized);
      const isoCode = response.country?.isoCode?.trim().toUpperCase();
      if (!isoCode || !/^[A-Z]{2}$/.test(isoCode)) {
        return {
          status: 'unresolved',
          countryCode: null,
          decision: 'blocked_unverified',
          checkedAt: now,
          reason: 'missing_country_iso',
        };
      }

      if (isoCode === 'IN') {
        return {
          status: 'resolved',
          countryCode: 'IN',
          decision: 'allowed_in',
          checkedAt: now,
          reason: 'matched_in',
        };
      }

      return {
        status: 'resolved',
        countryCode: isoCode,
        decision: 'blocked_non_in',
        checkedAt: now,
        reason: 'outside_india',
      };
    } catch (err) {
      const errName = err instanceof Error ? err.name : '';
      if (errName === 'AddressNotFoundError') {
        return {
          status: 'unresolved',
          countryCode: null,
          decision: 'blocked_unverified',
          checkedAt: now,
          reason: 'address_not_in_database',
        };
      }
      if (errName === 'ValueError') {
        return {
          status: 'invalid',
          countryCode: null,
          decision: 'blocked_unverified',
          checkedAt: now,
          reason: 'invalid_ip_value',
        };
      }
      return {
        status: 'unavailable',
        countryCode: null,
        decision: 'blocked_unverified',
        checkedAt: now,
        reason: 'geo_lookup_error',
      };
    }
  }
}

interface CompiledBlocklistCache {
  signature: string;
  hasRules: boolean;
  blocklists: Map<AnonymizerCategory, net.BlockList>;
}

const VALID_ANONYMIZER_CATEGORIES = new Set<AnonymizerCategory>([
  'vpn',
  'tor',
  'proxy',
  'hosting',
  'anonymizer',
]);

function parseBlocklistLine(rawLine: string): {
  category: AnonymizerCategory;
  target: string;
} | null {
  const withoutComment = rawLine.split('#', 1)[0]?.trim() ?? '';
  if (!withoutComment) {
    return null;
  }

  let category: AnonymizerCategory = 'anonymizer';
  let target = withoutComment;

  const prefixMatch = /^([a-zA-Z]+):(.*)$/.exec(withoutComment);
  if (prefixMatch && !withoutComment.includes('::')) {
    const maybeCat = prefixMatch[1]!.toLowerCase() as AnonymizerCategory;
    if (VALID_ANONYMIZER_CATEGORIES.has(maybeCat)) {
      category = maybeCat;
      target = prefixMatch[2]!.trim();
    }
  } else {
    const pipeIdx = withoutComment.indexOf('|');
    if (pipeIdx > 0) {
      const maybeCat = withoutComment.slice(0, pipeIdx).trim().toLowerCase() as AnonymizerCategory;
      if (VALID_ANONYMIZER_CATEGORIES.has(maybeCat)) {
        category = maybeCat;
        target = withoutComment.slice(pipeIdx + 1).trim();
      }
    }
  }

  if (!target) {
    return null;
  }

  return { category, target };
}

function addEntryToBlockList(list: net.BlockList, entry: string): boolean {
  const slashIdx = entry.indexOf('/');
  if (slashIdx === -1) {
    const normalized = normalizeIpAddress(entry);
    const version = net.isIP(normalized);
    if (version === 4 || version === 6) {
      list.addAddress(normalized, version === 6 ? 'ipv6' : 'ipv4');
      return true;
    }
    return false;
  }

  const networkPart = normalizeIpAddress(entry.slice(0, slashIdx));
  const prefixText = entry.slice(slashIdx + 1).trim();
  if (!/^\d+$/.test(prefixText)) {
    return false;
  }
  const prefix = Number.parseInt(prefixText, 10);
  const version = net.isIP(networkPart);
  if (version === 4 && prefix >= 0 && prefix <= 32) {
    list.addSubnet(networkPart, prefix, 'ipv4');
    return true;
  }
  if (version === 6 && prefix >= 0 && prefix <= 128) {
    list.addSubnet(networkPart, prefix, 'ipv6');
    return true;
  }
  return false;
}

export class ServerAnonymizerDetector implements AnonymizerDetector {
  private readonly mmdbHandle: FileCachedMmdbHandle | null;
  private readonly blocklistPaths: string[];
  private blocklistCache: CompiledBlocklistCache | null = null;

  constructor(options: {
    anonymizerMmdbPath?: string | undefined;
    anonymizerBlocklistPaths?: string[] | undefined;
  }) {
    this.mmdbHandle = options.anonymizerMmdbPath
      ? new FileCachedMmdbHandle(options.anonymizerMmdbPath)
      : null;
    this.blocklistPaths = (options.anonymizerBlocklistPaths ?? []).filter(
      (p) => p.trim().length > 0
    );
  }

  private async getBlocklists(): Promise<CompiledBlocklistCache | null> {
    if (this.blocklistPaths.length === 0) {
      return null;
    }

    const fileStats: Array<{ filePath: string; mtimeMs: number; size: number }> = [];
    for (const filePath of this.blocklistPaths) {
      try {
        const st = await fs.stat(filePath);
        if (st.isFile()) {
          fileStats.push({ filePath, mtimeMs: st.mtimeMs, size: st.size });
        }
      } catch {
        // Missing optional blocklist file; ignore unless none exist
      }
    }

    if (fileStats.length === 0) {
      this.blocklistCache = null;
      return null;
    }

    const signature = fileStats
      .map((s) => `${path.resolve(s.filePath)}:${s.mtimeMs}:${s.size}`)
      .join('|');

    if (this.blocklistCache && this.blocklistCache.signature === signature) {
      return this.blocklistCache.hasRules ? this.blocklistCache : null;
    }

    const blocklists = new Map<AnonymizerCategory, net.BlockList>();
    let ruleCount = 0;

    for (const entry of fileStats) {
      try {
        const raw = await fs.readFile(entry.filePath, 'utf8');
        const lines = raw.split(/\r?\n/);
        for (const line of lines) {
          const parsed = parseBlocklistLine(line);
          if (!parsed) {
            continue;
          }
          let list = blocklists.get(parsed.category);
          if (!list) {
            list = new net.BlockList();
            blocklists.set(parsed.category, list);
          }
          if (addEntryToBlockList(list, parsed.target)) {
            ruleCount += 1;
          }
        }
      } catch {
        // Skip unreadable blocklist file safely
      }
    }

    const compiled: CompiledBlocklistCache = {
      signature,
      hasRules: ruleCount > 0,
      blocklists,
    };
    this.blocklistCache = compiled;
    return compiled.hasRules ? compiled : null;
  }

  async isAvailable(): Promise<boolean> {
    const [mmdbReader, blocklists] = await Promise.all([
      this.mmdbHandle ? this.mmdbHandle.getReader() : Promise.resolve(null),
      this.getBlocklists(),
    ]);
    return mmdbReader !== null || blocklists !== null;
  }

  async detect(rawIp: string, now = new Date()): Promise<AnonymizerCheckResult> {
    const normalized = normalizeIpAddress(rawIp);
    const version = net.isIP(normalized);
    if (normalized === 'unknown' || (version !== 4 && version !== 6)) {
      return {
        status: 'unavailable',
        isAnonymizer: false,
        categories: [],
        provider: 'none',
        checkedAt: now,
      };
    }

    const [mmdbReader, blocklists] = await Promise.all([
      this.mmdbHandle ? this.mmdbHandle.getReader() : Promise.resolve(null),
      this.getBlocklists(),
    ]);

    if (!mmdbReader && !blocklists) {
      return {
        status: 'unavailable',
        isAnonymizer: false,
        categories: [],
        provider: 'none',
        checkedAt: now,
      };
    }

    const detectedCategories = new Set<AnonymizerCategory>();
    const activeProviders: string[] = [];

    if (mmdbReader) {
      activeProviders.push('maxmind-anonymous-ip');
      try {
        const anon = mmdbReader.anonymousIP(normalized);
        if (anon.isAnonymousVpn) detectedCategories.add('vpn');
        if (anon.isTorExitNode) detectedCategories.add('tor');
        if (anon.isPublicProxy || anon.isResidentialProxy) {
          detectedCategories.add('proxy');
        }
        if (anon.isHostingProvider) detectedCategories.add('hosting');
        if (anon.isAnonymous && detectedCategories.size === 0) {
          detectedCategories.add('anonymizer');
        }
      } catch (err) {
        const errName = err instanceof Error ? err.name : '';
        if (errName === 'BadMethodCallError') {
          try {
            const enterprise = mmdbReader.enterprise(normalized);
            const traits = enterprise.traits;
            if (traits.isAnonymousVpn) detectedCategories.add('vpn');
            if (traits.isTorExitNode) detectedCategories.add('tor');
            if (
              traits.isPublicProxy ||
              traits.isResidentialProxy ||
              traits.isAnonymousProxy
            ) {
              detectedCategories.add('proxy');
            }
            if (traits.isHostingProvider) detectedCategories.add('hosting');
            if (traits.isAnonymous && detectedCategories.size === 0) {
              detectedCategories.add('anonymizer');
            }
          } catch {
            // AddressNotFound or incompatible MMDB; treated cleanly below
          }
        }
        // AddressNotFoundError means IP is not listed in the anonymizer MMDB
      }
    }

    if (blocklists) {
      activeProviders.push('local-blocklist');
      const family = version === 6 ? 'ipv6' : 'ipv4';
      for (const [category, list] of blocklists.blocklists.entries()) {
        if (list.check(normalized, family)) {
          detectedCategories.add(category);
        }
      }
    }

    const categories = Array.from(detectedCategories);
    const provider =
      activeProviders.length > 1
        ? 'combined-anonymizer'
        : activeProviders[0] ?? 'none';

    if (categories.length > 0) {
      return {
        status: 'detected',
        isAnonymizer: true,
        categories,
        provider,
        checkedAt: now,
      };
    }

    return {
      status: 'clear',
      isAnonymizer: false,
      categories: [],
      provider,
      checkedAt: now,
    };
  }
}

export function createGeoCountryVerifier(env: AppEnv): GeoCountryVerifier {
  return new MaxMindGeoLite2CountryVerifier(env.geoRestriction.countryDbPath);
}

export function createAnonymizerDetector(env: AppEnv): AnonymizerDetector {
  return new ServerAnonymizerDetector({
    anonymizerMmdbPath: env.geoRestriction.anonymizerMmdbPath,
    anonymizerBlocklistPaths: env.geoRestriction.anonymizerBlocklistPaths,
  });
}

export interface GeoDatabaseIntegrityReport {
  ok: true;
  fileSizeBytes: number;
  inIpv4Decision: GeoDecision;
  inIpv6Decision: GeoDecision;
  foreignCountryCode: string;
  foreignDecision: GeoDecision;
  privateIpDecision: GeoDecision;
}

export async function verifyGeoIpDatabaseIntegrity(options: {
  dbPath: string;
  inIpv4Sample?: string;
  inIpv6Sample?: string;
  foreignIpSample?: string;
}): Promise<GeoDatabaseIntegrityReport> {
  const {
    dbPath,
    inIpv4Sample = '49.36.128.45',
    inIpv6Sample = '2405:201:4000::55',
    foreignIpSample = '8.8.8.8',
  } = options;

  let stat;
  try {
    stat = await fs.stat(dbPath);
  } catch {
    throw new Error(
      `GeoLite2 Country MMDB file is missing at resolved path (${path.basename(dbPath)}).`
    );
  }

  if (!stat.isFile() || stat.size === 0) {
    throw new Error('GeoLite2 Country MMDB file is empty or invalid.');
  }

  const verifier = new MaxMindGeoLite2CountryVerifier(dbPath);
  if (!(await verifier.isAvailable())) {
    throw new Error('GeoLite2 Country MMDB could not be parsed by MaxMind reader.');
  }

  const [inV4, inV6, foreign, priv] = await Promise.all([
    verifier.verifyCountry(inIpv4Sample),
    verifier.verifyCountry(inIpv6Sample),
    verifier.verifyCountry(foreignIpSample),
    verifier.verifyCountry('127.0.0.1'),
  ]);

  if (inV4.decision !== 'allowed_in' || inV4.countryCode !== 'IN') {
    throw new Error(
      `GeoLite2 integrity check failed for Indian IPv4 probe (${inV4.status}:${inV4.countryCode ?? 'null'}).`
    );
  }

  if (inV6.decision !== 'allowed_in' || inV6.countryCode !== 'IN') {
    throw new Error(
      `GeoLite2 integrity check failed for Indian IPv6 probe (${inV6.status}:${inV6.countryCode ?? 'null'}).`
    );
  }

  if (
    foreign.decision !== 'blocked_non_in' ||
    !foreign.countryCode ||
    foreign.countryCode === 'IN'
  ) {
    throw new Error(
      `GeoLite2 integrity check failed for non-Indian probe (${foreign.status}:${foreign.countryCode ?? 'null'}).`
    );
  }

  if (priv.decision !== 'blocked_unverified') {
    throw new Error(
      `GeoLite2 integrity check failed for private IP fail-closed test (${priv.decision}).`
    );
  }

  return {
    ok: true,
    fileSizeBytes: stat.size,
    inIpv4Decision: inV4.decision,
    inIpv6Decision: inV6.decision,
    foreignCountryCode: foreign.countryCode,
    foreignDecision: foreign.decision,
    privateIpDecision: priv.decision,
  };
}

export async function assertGeoIpReadyForServer(
  env: AppEnv,
  geoCountryVerifier: GeoCountryVerifier = createGeoCountryVerifier(env)
): Promise<boolean> {
  const available = await geoCountryVerifier.isAvailable();
  if (!available) {
    const message =
      'Required GeoLite2 Country database is missing or unreadable. Configure MAXMIND_ACCOUNT_ID/MAXMIND_LICENSE_KEY and run `npm run geoip:update` before starting production server.';
    if (env.isProduction) {
      throw new Error(message);
    }
    console.warn(`[geoip] WARNING: ${message} Voting endpoints will fail closed (503).`);
  }
  return available;
}

export async function evaluateVoterLocationAndPrivacy(params: {
  rawIp: string;
  geoVerifier: GeoCountryVerifier;
  anonymizerDetector: AnonymizerDetector;
  now?: Date;
}): Promise<VoterGeoPrivacyEvaluation> {
  const { rawIp, geoVerifier, anonymizerDetector, now = new Date() } = params;

  const geo = await geoVerifier.verifyCountry(rawIp, now);

  if (geo.decision === 'blocked_unverified') {
    return {
      allowed: false,
      httpStatus: 503,
      errorCode: 'VOTING_LOCATION_UNVERIFIED',
      voterMessage:
        'We could not verify your location right now. Please turn off any private relay or network proxy, use a direct internet connection, and retry or contact support.',
      geo,
      anonymizer: {
        status: 'unavailable',
        isAnonymizer: false,
        categories: [],
        provider: 'none',
        checkedAt: now,
      },
    };
  }

  const anonymizer = await anonymizerDetector.detect(rawIp, now);

  if (anonymizer.status === 'detected') {
    return {
      allowed: false,
      httpStatus: 403,
      errorCode: 'VOTING_ANONYMIZER_NOT_ALLOWED',
      voterMessage:
        'Voting is not allowed over VPN, proxy, Tor, or hosting networks. Please switch to a direct mobile carrier or broadband connection in India and try again.',
      geo,
      anonymizer,
    };
  }

  if (geo.decision === 'blocked_non_in' || geo.countryCode !== 'IN') {
    return {
      allowed: false,
      httpStatus: 403,
      errorCode: 'VOTING_COUNTRY_NOT_ALLOWED',
      voterMessage:
        'Voting for Ayodhya Mahotsav is restricted to voters located in India.',
      geo,
      anonymizer,
    };
  }

  return {
    allowed: true,
    httpStatus: 200,
    errorCode: 'OK',
    voterMessage: 'Location verified for voting in India.',
    geo,
    anonymizer,
  };
}
