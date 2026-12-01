import { describe, expect, it } from 'vitest';
import { formatExport } from './exportFormat.ts';
import { initialCodes, MOODS, normalizeCodes, toggleCode } from './moods.ts';

const queue = [{ i: 47 }, { i: 52 }, { i: 53 }, { i: 60 }, { i: 2072 }];

describe('formatExport', () => {
  it('matches the contract example', () => {
    expect(formatExport(queue.slice(0, 3), { 47: 'HN', 52: '', 53: 'SE' }, new Set([47, 52, 53]))).toBe('MOODS 47:HN 52:- 53:SE');
  });

  it('orders codes by button order P F C W H N R O S E L, whatever order they were picked in', () => {
    expect(formatExport([{ i: 1 }], { 1: 'LESORNHWCFP' }, new Set([1]))).toBe('MOODS 1:PFCWHNROSEL');
    expect(formatExport([{ i: 1 }], { 1: 'FP' }, new Set([1]))).toBe('MOODS 1:PF');
    expect(formatExport([{ i: 1 }], { 1: 'OR' }, new Set([1]))).toBe('MOODS 1:RO');
    expect(formatExport([{ i: 1 }], { 1: 'SOFC' }, new Set([1]))).toBe('MOODS 1:FCOS');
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

describe('the F and O moods', () => {
  it('produces the example export', () => {
    const q = [{ i: 47 }, { i: 52 }, { i: 53 }];
    expect(formatExport(q, { 47: 'FP', 52: '', 53: 'OR' }, new Set([47, 52, 53]))).toBe('MOODS 47:PF 52:- 53:RO');
  });

  it('has 11 buttons in the new order', () => {
    expect(MOODS.map((m) => m.code).join('')).toBe('PFCWHNROSEL');
    expect(MOODS.find((m) => m.code === 'F')?.label).toBe('חפלה');
    expect(MOODS.find((m) => m.code === 'O')?.label).toBe('פוקוס ולימודים');
  });

  it('keeps selections saved before the update (old 9-mood data)', () => {
    // localStorage from the 9-mood version: same key, same shape, codes from the old set.
    const saved = { 47: 'HN', 52: '', 56: 'LSE', 61: 'PCWHNRSEL' };
    const out = formatExport([{ i: 47 }, { i: 52 }, { i: 56 }, { i: 61 }], saved, new Set([47, 52, 56, 61]));
    expect(out).toBe('MOODS 47:HN 52:- 56:SEL 61:PCWHNRSEL');
  });
});

describe('initialCodes (pre-selection for unsaved songs)', () => {
  const song = (guess: string, title: string, artists: string[]) => ({ guess, title, artists });

  it('adds F when the guess has P and the title is Hebrew', () => {
    expect(initialCodes(song('P', 'שמישהו יעצור אותי', ['עדן חסון']))).toBe('PF');
    expect(initialCodes(song('LP', 'פתאום אהבה', ['איתי לוי']))).toBe('PFL');
  });

  it('adds F when only an artist is Hebrew', () => {
    expect(initialCodes(song('P', 'Shir Hafreicha', ['עפרה חזה']))).toBe('PF');
    expect(initialCodes(song('P', 'Pope Is a Rockstar', ['SALES', 'אודיה']))).toBe('PF');
  });

  it('leaves every other guess as it is', () => {
    expect(initialCodes(song('P', 'Pope Is a Rockstar', ['SALES']))).toBe('P');
    expect(initialCodes(song('H', 'השמלה החדשה שלי', ['רן דנקר']))).toBe('H');
    expect(initialCodes(song('', 'נוסע', ['אליעד']))).toBe('');
    expect(initialCodes(song('RE', 'אייכה', ['שולי רנד']))).toBe('RE');
    expect(initialCodes(song('LP', 'Opalite', ['Taylor Swift']))).toBe('PL');
  });
});

describe('mood codes', () => {
  it('toggles in button order', () => {
    expect(toggleCode('', 'L')).toBe('L');
    expect(toggleCode('L', 'P')).toBe('PL');
    expect(toggleCode('PL', 'P')).toBe('L');
    expect(toggleCode('PL', 'F')).toBe('PFL');
    expect(toggleCode('RS', 'O')).toBe('ROS');
  });

  it('normalizes a guess', () => {
    expect(normalizeCodes('LP')).toBe('PL');
    expect(normalizeCodes('RE')).toBe('RE');
    expect(normalizeCodes('')).toBe('');
  });
});
