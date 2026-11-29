import { describe, expect, it } from 'vitest';
import { sha1 } from '../src/lib/util';
import type { SeedPlaylist } from '../src/seeds';
import { seedSourceRef } from '../src/services/catalog';

const playlist = (tracks: SeedPlaylist['tracks']): SeedPlaylist => ({
  id: 'p',
  title: 'P',
  description: null,
  lang: 'en',
  collection: null,
  storefront: 'US',
  tracks,
});

describe('seedSourceRef', () => {
  it('keeps the old ref for seeds without notes or pins', () => {
    const p = playlist([{ title: 'Jolene', artist: 'Dolly Parton' }]);
    expect(seedSourceRef('apple', p)).toBe(sha1(JSON.stringify({ p: 'apple', t: [['Jolene', 'Dolly Parton', '']] })));
  });

  it('changes when a pin changes, so a better version replaces the old one', () => {
    const a = seedSourceRef('apple', playlist([{ title: 'Jolene', artist: 'Dolly Parton', apple: '1725516378' }]));
    const b = seedSourceRef('apple', playlist([{ title: 'Jolene', artist: 'Dolly Parton', apple: '1062400330' }]));
    expect(a).not.toBe(b);
    // Another provider's pin doesn't matter to this one.
    const s1 = seedSourceRef('spotify', playlist([{ title: 'Jolene', artist: 'Dolly Parton', apple: '1725516378' }]));
    const s2 = seedSourceRef('spotify', playlist([{ title: 'Jolene', artist: 'Dolly Parton', apple: '1062400330' }]));
    expect(s1).toBe(s2);
  });
});
