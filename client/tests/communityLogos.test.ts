import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  COMMUNITY_LOGOS,
  COMMUNITY_SHOWCASE_HEADER,
  MAIN_EVENT_BRAND,
} from '../src/constants/communityLogos';

describe('Community Logo Showcase Configuration', () => {
  it('defines the exact five showcase logos and exact names without designations', () => {
    expect(MAIN_EVENT_BRAND.name).toBe('UP Creators Award');
    expect(COMMUNITY_SHOWCASE_HEADER.title).toBe('Our Community');
    expect(COMMUNITY_SHOWCASE_HEADER.subtitle).toBe(
      'The names behind the celebration'
    );

    expect(COMMUNITY_LOGOS.map((item) => item.name)).toEqual([
      'UP Creators Award',
      'Daisy Delight Cafe & Restaurant',
      'Ayodhya Mahotsav',
      'Uttar Pradesh Tourism',
      'Yuvi Creations',
    ]);

    const forbiddenDesignations =
      /(organiser|organizer|sponsor|presented by|supported by|official partner|powered by)/i;
    for (const logo of COMMUNITY_LOGOS) {
      expect(logo.name).not.toMatch(forbiddenDesignations);
      expect(logo.width).toBeGreaterThan(0);
      expect(logo.height).toBeGreaterThan(0);
    }
  });

  it('points to existing optimized WebP asset files in client/public/assets/logos', () => {
    const publicRoot = path.resolve(process.cwd(), 'public');

    const mainAssetPath = path.join(
      publicRoot,
      decodeURIComponent(MAIN_EVENT_BRAND.logoSrc.replace(/^\//, ''))
    );
    expect(fs.existsSync(mainAssetPath)).toBe(true);

    for (const logo of COMMUNITY_LOGOS) {
      expect(logo.src.endsWith('.webp')).toBe(true);
      const diskPath = path.join(
        publicRoot,
        decodeURIComponent(logo.src.replace(/^\//, ''))
      );
      expect(fs.existsSync(diskPath)).toBe(true);
      expect(fs.statSync(diskPath).size).toBeGreaterThan(1000);
    }
  });
});
