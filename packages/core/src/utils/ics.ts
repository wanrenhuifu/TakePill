import { CalendarScheduleSchema, type CalendarSchedule } from '@pillclear/shared';

const utf8 = new TextEncoder();

function escapeText(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/\r\n|[\r\n]/g, '\\n')
    .replace(/[;,]/g, '\\$&').replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '');
}

function fold(line: string): string {
  let size = 0;
  let result = '';
  for (const char of line) {
    const bytes = utf8.encode(char).length;
    if (size + bytes > 75) {
      result += '\r\n ';
      size = 1; // The continuation space counts toward the 75-octet limit.
    }
    result += char;
    size += bytes;
  }
  return result;
}

// Stable 64-bit FNV-1a over the opaque local batch ID only, not schedule contents.
function batchKey(batchId: string): string {
  let hash = 0xcbf29ce484222325n;
  for (const byte of utf8.encode(batchId)) hash = BigInt.asUintN(64, (hash ^ BigInt(byte)) * 0x100000001b3n);
  return hash.toString(16).padStart(16, '0');
}

/**
 * Serializes confirmed schedules, one daily event per time. DTSTART is floating local wall-clock
 * time (no TZID or Z), so 08:00 remains 08:00 in the calendar's local zone, including across DST.
 * DTSTAMP is UTC. Pass an opaque, locally assigned batch ID; UIDs are stable by batch and event position.
 */
export function generateIcsSchedule(schedules: readonly CalendarSchedule[], batchId: string, now = new Date()): string {
  const iso = now.toISOString();
  if (iso.length !== 24) throw new RangeError('DTSTAMP must have a four-digit UTC year');
  const stamp = iso.slice(0, 19).replace(/[-:]/g, '') + 'Z';
  const key = batchKey(batchId);
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//PillClear//Medication Schedule//EN'];

  for (const [scheduleIndex, input] of schedules.entries()) {
    const { medication, doseNote, startDate, times, days, notes } = CalendarScheduleSchema.parse(input);
    const summary = escapeText(medication);
    const description = escapeText(notes === null ? doseNote : `${doseNote}\n${notes}`);
    const date = startDate.replace(/-/g, '');
    const rule = days === null ? 'FREQ=DAILY' : `FREQ=DAILY;COUNT=${days}`;
    for (const [timeIndex, time] of times.entries()) {
      lines.push(
        'BEGIN:VEVENT',
        `UID:${key}-${scheduleIndex}-${timeIndex}@pillclear`,
        `DTSTAMP:${stamp}`,
        `DTSTART:${date}T${time.replace(':', '')}00`,
        `RRULE:${rule}`,
        `SUMMARY:${summary}`,
        `DESCRIPTION:${description}`,
        'BEGIN:VALARM',
        'ACTION:DISPLAY',
        'TRIGGER:-PT10M',
        `DESCRIPTION:${summary}`,
        'END:VALARM',
        'END:VEVENT',
      );
    }
  }

  lines.push('END:VCALENDAR');
  return `${lines.map(fold).join('\r\n')}\r\n`;
}
