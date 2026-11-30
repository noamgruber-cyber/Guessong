import { describe, expect, it } from 'vitest';
import { formatExport } from './exportFormat.ts';
import { normalizeCodes, toggleCode } from './moods.ts';

const queue = [{ i: 47 }, { i: 52 }, { i: 53 }, { i: 60 }, { i: 2072 }];

describe('formatExport', () => {
  it('matches the contract example', () => {
    expect(formatExport(queue.slice(0, 3), { 47: 'HN', 52: '', 53: 'SE' }, new Set([47, 52, 53]))).toBe('MOODS 47:HN 52:- 53:SE');
  });

  it('orders codes by button order P C W H N R S E L, whatever order they were picked in', () => {
    expect(formatExport([{ i: 1 }], { 1: 'LESRNHWCP' }, new Set([1]))).toBe('MOODS 1:PCWHNRSEL');
    expect(formatExport([{ i: 1 }], { 1: 'NH' }, new Set([1]))).toBe('MOODS 1:HN');
    expect(formatExport([{ i: 1 }], { 1: 'EL' }, new Set([1]))).toBe('MOODS 1:EL');
    expect(formatExport([{ i: 1 }], { 1: 'ES' }, new Set([1]))).toBe('MOODS 1:SE');
  });

  it('writes "-" for a reviewed song with no mood', () => {
    expect(formatExport([{ i: 9 }], { 9: '' }, new Set([9]))).toBe('MOODS 9:-');
    expect(formatExport([{ i: 9 }], {}, new Set([9]))).toBe('MOODS 9:-');
  });

  it('omits unreviewed songs even when they have a selection', () => {
    expect(formatExport(queue, { 47: 'H', 52: 'S', 53: 'L', 60: 'P', 2072: 'R' }, new Set([52, 2072]))).toBe('MOODS 52:S 2072:R');
  });

  it('follows queue order, not the order songs were reviewed in', () => {
    expect(formatExport(queue, { 47: 'H', 53: 'L', 60: 'P' }, new Set([60, 47, 53]))).toBe('MOODS 47:H 53:L 60:P');
  });

  it('drops unknown or repeated codes', () => {
    expect(formatExport([{ i: 5 }], { 5: 'hhxL ' }, new Set([5]))).toBe('MOODS 5:HL');
  });

  it('is just "MOODS" when nothing is reviewed', () => {
    expect(formatExport(queue, { 47: 'H' }, new Set())).toBe('MOODS');
  });

  it('keeps the original song numbers (never renumbers)', () => {
    const out = formatExport(queue, { 2072: 'C' }, new Set([2072]));
    expect(out).toBe('MOODS 2072:C');
  });
});

describe('mood codes', () => {
  it('toggles in button order', () => {
    expect(toggleCode('', 'L')).toBe('L');
    expect(toggleCode('L', 'P')).toBe('PL');
    expect(toggleCode('PL', 'P')).toBe('L');
  });

  it('normalizes a guess', () => {
    expect(normalizeCodes('LP')).toBe('PL');
    expect(normalizeCodes('RE')).toBe('RE');
    expect(normalizeCodes('')).toBe('');
  });
});
