import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { SHOPS } from '../../src/shops/registry';

interface Manifest {
  manifest_version: number;
  permissions: string[];
  host_permissions: string[];
  content_scripts: { matches: string[] }[];
}

const manifest = JSON.parse(readFileSync('static/manifest.json', 'utf8')) as Manifest;

describe('manifest', () => {
  it('is MV3', () => {
    expect(manifest.manifest_version).toBe(3);
  });

  it('requests only the permissions documented in the README', () => {
    // Adding a permission must be a deliberate decision: update this list and the README together.
    expect([...manifest.permissions].sort()).toEqual(
      ['alarms', 'notifications', 'offscreen', 'storage'].sort(),
    );
  });

  it('never requests broad host access', () => {
    for (const h of manifest.host_permissions) {
      expect(h).not.toMatch(/<all_urls>|^\*:|^https?:\/\/\*\//);
    }
  });

  it('covers exactly the hosts of the registered shops', () => {
    const wanted = SHOPS.flatMap((s) => [...s.hostPatterns]).sort();
    expect([...manifest.host_permissions].sort()).toEqual(wanted);
    expect(manifest.content_scripts.flatMap((c) => c.matches).sort()).toEqual(wanted);
  });

  it('only injects content scripts into hosts it has permission for', () => {
    const hosts = new Set(manifest.host_permissions);
    for (const cs of manifest.content_scripts) {
      for (const m of cs.matches) expect(hosts.has(m)).toBe(true);
    }
  });
});
