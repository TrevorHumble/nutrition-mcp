// The log day: 4 am to 4 am on Pacific time, right across clock changes and the new year.
import { describe, expect, it } from 'vitest';
import { isLogDay, localTime, logDay } from '../src/log/day';

const PACIFIC = 'America/Los_Angeles';
const day = (iso: string) => logDay(new Date(iso), PACIFIC, 4);

describe('logDay', () => {
  it('counts a 1:30 am snack toward the day before', () => {
    expect(day('2026-12-31T09:30:00Z')).toBe('2026-12-30');
  });

  it('starts the new day at 4 am', () => {
    expect(day('2026-12-31T11:59:00Z')).toBe('2026-12-30'); // 3:59 am
    expect(day('2026-12-31T12:00:00Z')).toBe('2026-12-31'); // 4:00 am
    expect(day('2026-12-31T12:30:00Z')).toBe('2026-12-31');
  });

  it('reads the local clock on the clock-change days', () => {
    expect(day('2027-03-14T11:30:00Z')).toBe('2027-03-14'); // 4:30 am PDT
    expect(day('2027-11-07T11:30:00Z')).toBe('2027-11-06'); // 3:30 am PST
  });

  it('steps back across the new year', () => {
    expect(day('2027-01-01T08:00:00Z')).toBe('2026-12-31'); // midnight Pacific
  });

  it('keeps the calendar day when the day starts at midnight', () => {
    expect(logDay(new Date('2026-12-31T09:30:00Z'), PACIFIC, 0)).toBe('2026-12-31');
  });
});

describe('isLogDay', () => {
  it('takes a real YYYY-MM-DD date only', () => {
    expect(isLogDay('2026-12-31')).toBe(true);
    expect(isLogDay('2028-02-29')).toBe(true);
    for (const bad of [
      '2026-02-30',
      '2026-13-01',
      '12/31/2026',
      '2026-12-31T00:00',
      '',
      ' 2026-12-31',
    ]) {
      expect(isLogDay(bad), bad).toBe(false);
    }
  });
});

describe('localTime', () => {
  it('shows the Pacific clock with its zone', () => {
    expect(localTime(Date.parse('2026-12-31T09:05:00Z'), PACIFIC)).toBe('Dec 31, 1:05 AM PST');
  });
});
