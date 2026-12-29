// client/src/utils/dateUtils.js
import dayjs from 'dayjs';
import i18n from '../i18n';

// Trip and item dates are stored as plain calendar days ('YYYY-MM-DD') with
// no time zone. Two JavaScript habits silently move them by a day:
//
//   new Date('2026-08-10')        parses as UTC midnight — in the Americas
//                                 that is still 9 August on the local clock
//   date.toISOString().slice(0, 10)  converts to UTC first — east of
//                                 Greenwich a local-midnight date falls back
//                                 to the previous day
//
// Always go through these helpers instead.

/** A stored 'YYYY-MM-DD' (or a Date) as a Date at LOCAL midnight of that day. */
export const toLocalDate = (value) => {
  if (!value) return null;
  if (value instanceof Date) return value;
  const parsed = dayjs(String(value).slice(0, 10));
  return parsed.isValid() ? parsed.toDate() : null;
};

/** The LOCAL calendar day of a Date, as 'YYYY-MM-DD'. */
export const toDateString = (date) => (date ? dayjs(date).format('YYYY-MM-DD') : null);

/** Today's local calendar day, as 'YYYY-MM-DD'. */
export const todayString = () => dayjs().format('YYYY-MM-DD');

/**
 * Where a trip stands today, by calendar day: it is 'active' from the first
 * moment of its start date to the last moment of its end date. (Comparing
 * against the end date's midnight made a trip "completed" all through its
 * last day, and a one-day trip never active at all.)
 *
 * @returns {'upcoming'|'active'|'completed'}
 */
export const getTripStatus = (trip, now = dayjs()) => {
  if (!trip?.start_date || !trip?.end_date) return 'upcoming';
  if (now.isBefore(dayjs(String(trip.start_date).slice(0, 10)), 'day')) return 'upcoming';
  if (now.isAfter(dayjs(String(trip.end_date).slice(0, 10)), 'day')) return 'completed';
  return 'active';
};

/**
 * Whole calendar days from today until a date: 0 = today, 1 = tomorrow.
 * (A plain diff from the current time truncates: at 3 pm, tomorrow's
 * midnight is "0 days" away.)
 */
export const daysUntil = (date, now = dayjs()) =>
  dayjs(String(date).slice(0, 10)).startOf('day').diff(now.startOf('day'), 'day');

// ---------------------------------------------------------------------------
// Displaying dates in the user's language.
//
// The display patterns used across the app, with what they mean. English
// keeps the exact dayjs output; any other language goes through Intl, which
// also puts the parts in that language's order ("10 août 2026", not
// "août 10, 2026").
// ---------------------------------------------------------------------------
const DISPLAY_PATTERNS = {
  'MMM D': { month: 'short', day: 'numeric' },
  'D MMM': { month: 'short', day: 'numeric' },
  'MMM D, YYYY': { month: 'short', day: 'numeric', year: 'numeric' },
  'dddd, MMM D': { weekday: 'long', month: 'short', day: 'numeric' },
  'ddd, MMM D': { weekday: 'short', month: 'short', day: 'numeric' },
  'dddd, MMM D, YYYY': { weekday: 'long', month: 'short', day: 'numeric', year: 'numeric' },
  'MMMM YYYY': { month: 'long', year: 'numeric' },
  'ddd': { weekday: 'short' },
};

/**
 * Format a date for display.
 * @param {string|Date|import('dayjs').Dayjs} value a stored 'YYYY-MM-DD', a
 *   timestamp, a Date or a dayjs object
 * @param {keyof DISPLAY_PATTERNS} pattern one of the patterns above
 */
export const formatDate = (value, pattern = 'MMM D, YYYY') => {
  if (value === null || value === undefined || value === '') return '';
  const moment = dayjs.isDayjs(value) ? value : dayjs(value);
  if (!moment.isValid()) return '';

  const language = i18n.resolvedLanguage || i18n.language || 'en';
  const options = DISPLAY_PATTERNS[pattern];
  if (language.startsWith('en') || !options) return moment.format(pattern);

  try {
    return new Intl.DateTimeFormat(language, options).format(moment.toDate());
  } catch {
    return moment.format(pattern);
  }
};

/**
 * Trip items that no day of the trip shows.
 *
 * The timeline only has days from the trip's start to its end. Shortening or
 * moving a trip can leave items dated outside that range: they still exist
 * (and still count in the tab badges) but appear on no day, so there is no
 * card left to open them from. Edit Trip uses this to warn before saving,
 * and the timeline to list them in a section of their own.
 *
 * - an activity is outside when its date is;
 * - a stay when neither its check-in nor its check-out day is in range
 *   (those are the two days it is shown on);
 * - a transport when it does not touch any trip day and is not the
 *   "arrives the evening before" leg the timeline shows ahead of day 1.
 */
export const findItemsOutsideTrip = ({ startDate, endDate, activities = [], lodging = [], transportation = [] }) => {
  const day = (value) => (value ? dayjs(String(value).slice(0, 10)).format('YYYY-MM-DD') : null);
  const start = day(startDate);
  const end = day(endDate);
  if (!start || !end) return { activities: [], lodging: [], transportation: [], count: 0 };

  const inRange = (d) => !!d && d >= start && d <= end;
  const dayBeforeStart = dayjs(start).subtract(1, 'day').format('YYYY-MM-DD');

  const outside = {
    activities: activities.filter((a) => !inRange(day(a.date))),
    lodging: lodging.filter((l) => !inRange(day(l.check_in)) && !inRange(day(l.check_out))),
    transportation: transportation.filter((t) => {
      const departure = day(t.departure_date);
      const arrival = day(t.arrival_date) || departure;
      if (!departure) return false;
      const touchesTrip = departure <= end && arrival >= start;
      const eveningBefore = departure < start && arrival === dayBeforeStart;
      return !touchesTrip && !eveningBefore;
    }),
  };
  outside.count = outside.activities.length + outside.lodging.length + outside.transportation.length;
  return outside;
};
