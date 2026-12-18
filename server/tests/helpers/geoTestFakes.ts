import type {
  AnonymizerCheckResult,
  AnonymizerDetector,
  GeoCountryResult,
  GeoCountryVerifier,
} from '../../src/services/geoLocation.service.js';

export class SyntheticIndiaGeoVerifier implements GeoCountryVerifier {
  async isAvailable(): Promise<boolean> {
    return true;
  }

  async verifyCountry(_rawIp: string, now = new Date()): Promise<GeoCountryResult> {
    return {
      status: 'resolved',
      countryCode: 'IN',
      decision: 'allowed_in',
      checkedAt: now,
      reason: 'synthetic_test_in',
    };
  }
}

export class SyntheticClearAnonymizerDetector implements AnonymizerDetector {
  async isAvailable(): Promise<boolean> {
    return true;
  }

  async detect(_rawIp: string, now = new Date()): Promise<AnonymizerCheckResult> {
    return {
      status: 'clear',
      isAnonymizer: false,
      categories: [],
      provider: 'synthetic-test',
      checkedAt: now,
    };
  }
}
