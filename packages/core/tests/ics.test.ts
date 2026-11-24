import type { CalendarSchedule } from '@pillclear/shared';
import { describe, expect, it } from 'vitest';
import { generateIcsSchedule } from '../src/browser';
import { generateIcsSchedule as rootExport } from '../src/index';

const now = new Date('2026-11-24T08:10:20.333+08:00');
const batchId = 'local-batch-1';
const schedule: CalendarSchedule = {
  medication: '示例药', doseNote: '用法记录', startDate: '2026-12-01', times: ['08:00', '20:30'], days: 7, notes: null,
};
const unfold = (ics: string) => ics.replace(/\r\n /g, '');
const uids = (ics: string) => unfold(ics).match(/^UID:.+$/gm);

describe('iCalendar schedule export', () => {
  it('uses floating event times, UTC timestamps, and display alarms ten minutes early', () => {
    expect(rootExport).toBe(generateIcsSchedule);
    const ics = generateIcsSchedule([schedule], batchId, now);
    expect(ics.startsWith('BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:')).toBe(true);
    expect(ics.endsWith('END:VCALENDAR\r\n')).toBe(true);
    expect(ics.replaceAll('\r\n', '')).not.toMatch(/[\r\n]/);
    const events = ics.match(/BEGIN:VEVENT\r\n[\s\S]*?END:VEVENT\r\n/g) ?? [];
    expect(events).toHaveLength(2);
    for (const [index, dtstart] of ['080000', '203000'].entries()) {
      expect(events[index]).toContain('DTSTAMP:20261124T001020Z\r\n');
      expect(events[index]).toContain(`DTSTART:20261201T${dtstart}\r\n`);
      expect(events[index]).toContain('RRULE:FREQ=DAILY;COUNT=7\r\n');
      expect(events[index]).toContain('BEGIN:VALARM\r\nACTION:DISPLAY\r\nTRIGGER:-PT10M\r\nDESCRIPTION:示例药\r\nEND:VALARM\r\n');
    }
  });

  it('uses DAILY with no limit for null days and COUNT=1 for a one-day schedule', () => {
    const ics = generateIcsSchedule([{ ...schedule, days: null }, { ...schedule, days: 1 }], batchId, now);
    expect(ics.match(/^RRULE:[^\r]+/gm)).toEqual([
      'RRULE:FREQ=DAILY', 'RRULE:FREQ=DAILY', 'RRULE:FREQ=DAILY;COUNT=1', 'RRULE:FREQ=DAILY;COUNT=1',
    ]);
  });

  it('escapes text and folds UTF-8 without splitting Chinese or emoji characters', () => {
    const longText = '中'.repeat(21) + '💊'.repeat(30);
    const ics = generateIcsSchedule([{
      ...schedule, medication: `${longText},药;\\片`, doseNote: '甲\r乙\r\n丙\n丁', notes: '备注\r\nEND:VEVENT',
    }], batchId, now);
    expect(ics).toContain('\r\n ');
    for (const line of ics.split('\r\n')) {
      expect(Buffer.byteLength(line, 'utf8')).toBeLessThanOrEqual(75);
      expect(line).not.toMatch(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/);
    }
    const logical = unfold(ics);
    expect(logical).toContain(`SUMMARY:${longText}\\,药\\;\\\\片\r\n`);
    expect(logical).toContain('DESCRIPTION:甲\\n乙\\n丙\\n丁\\n备注\\nEND:VEVENT\r\n');
    expect(logical.match(/^END:VEVENT\r$/gm)).toHaveLength(2);
  });

  it('generates distinct, deterministic UIDs from batch and position, not private text or times', () => {
    const first = uids(generateIcsSchedule([schedule, schedule], batchId, now));
    expect(first).toHaveLength(4);
    expect(new Set(first).size).toBe(4);
    expect(first?.every(uid => /^UID:[0-9a-f]{16}-\d+-\d+@pillclear$/.test(uid))).toBe(true);
    const changed = { ...schedule, medication: '另一个名称', doseNote: '另一个记录', notes: '私密备注', startDate: '2027-01-01', times: ['09:00', '21:00'] };
    expect(uids(generateIcsSchedule([changed, changed], batchId, new Date('2027-02-01T00:00:00Z')))).toEqual(first);
    expect(uids(generateIcsSchedule([schedule, schedule], 'local-batch-2', now))).not.toEqual(first);
  });

  it('rejects invalid date, time, or duplicate times instead of emitting malformed content', () => {
    expect(() => generateIcsSchedule([{ ...schedule, startDate: '2026-02-30' }], batchId, now)).toThrow();
    expect(() => generateIcsSchedule([{ ...schedule, times: ['08:00\r\nX-FAKE:1'] }], batchId, now)).toThrow();
    expect(() => generateIcsSchedule([{ ...schedule, times: ['08:00', '08:00'] }], batchId, now)).toThrow();
  });
});
