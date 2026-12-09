// Shared presentation helpers. Calendar dates and UTC audit timestamps are distinct.
export const ARIZONA_TIME_ZONE = 'America/Phoenix';
const calendarFormatter = new Intl.DateTimeFormat('en-US', {
  month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC',
});
const timestampFormatter = new Intl.DateTimeFormat('en-US', {
  timeZone: ARIZONA_TIME_ZONE, month: 'short', day: 'numeric', year: 'numeric',
  hour: 'numeric', minute: '2-digit', hour12: true,
});

// Known date-only SQL / business fields retain the recorded calendar day,
// including legacy midnight serialization. Never convert these into Arizona instants.
export function formatBusinessDate(value) {
  const match = /^(\d{4}-\d{2}-\d{2})(?:$|[T ])/.exec(String(value ?? '').trim());
  if (!match) return '—';
  const date = new Date(`${match[1]}T12:00:00Z`);
  return Number.isFinite(date.valueOf()) && date.toISOString().slice(0, 10) === match[1]
    ? calendarFormatter.format(date) : '—';
}

// For fields explicitly designated UTC by the API contract. SQL datetime2 may
// omit the zone; explicit offsets are respected, not interpreted as browser time.
export function parseUtcInstant(value) {
  const raw = String(value ?? '').trim();
  if (!/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(raw) || formatBusinessDate(raw) === '—') return null;
  const iso = raw.replace(' ', 'T');
  const normalized = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(iso) ? iso : `${iso}Z`;
  const date = new Date(normalized);
  return Number.isFinite(date.valueOf()) ? date : null;
}
export function formatArizonaTimestamp(value) {
  const date = parseUtcInstant(value);
  return date ? timestampFormatter.format(date) + ' AZ' : '—';
}
