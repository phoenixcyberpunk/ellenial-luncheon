// Ellenial Lunch — closed days and holidays.
//
// A restaurant that's closed isn't a broken reader. Two ways we know:
// 1. Their page says so: "Julledigt vi ses igen I Januari (11 januari)", "STÄNGT - GOD JUL",
//    "Christmas closed - We'll see you in January". isClosedNotice() spots such lines
//    (Swedish and English) and reopenDate() reads the date they give, if any.
// 2. The calendar: Swedish public holidays (röda dagar) plus the eves most places close
//    (julafton, nyårsafton, midsommarafton), and the Christmas stretch from the Monday of
//    Christmas week through Trettondagen. All calculated, nothing to keep up by hand.
// A place with no menu on such a day is "probably closed": no alert, a quiet card.

const DAY = 86400000;
const iso = (d) => d.toISOString().slice(0, 10);
const utc = (y, m, d) => new Date(Date.UTC(y, m - 1, d));
const parse = (s) => { const [y, m, d] = s.split('-').map(Number); return utc(y, m, d); };
const addDays = (s, n) => iso(new Date(parse(s).getTime() + n * DAY));

// Easter Sunday (anonymous Gregorian algorithm)
function easter(y) {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4;
  const f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31), day = ((h + l - 7 * m + 114) % 31) + 1;
  return iso(utc(y, month, day));
}
// First date from `from` (inclusive) that falls on weekday `dow` (0 = Sunday)
const firstWeekday = (from, dow) => { let s = from; while (parse(s).getUTCDay() !== dow) s = addDays(s, 1); return s; };

// Red days and the eves treated as days off, for one year: { 'YYYY-MM-DD': name }
export function swedishDaysOff(y) {
  const e = easter(y);
  const midsommardagen = firstWeekday(`${y}-06-20`, 6);
  const days = {
    [`${y}-01-01`]: 'Nyårsdagen',
    [`${y}-01-06`]: 'Trettondedag jul',
    [addDays(e, -2)]: 'Långfredagen',
    [e]: 'Påskdagen',
    [addDays(e, 1)]: 'Annandag påsk',
    [`${y}-05-01`]: 'Första maj',
    [addDays(e, 39)]: 'Kristi himmelsfärd',
    [`${y}-06-06`]: 'Nationaldagen',
    [addDays(midsommardagen, -1)]: 'Midsommarafton',
    [midsommardagen]: 'Midsommardagen',
    [firstWeekday(`${y}-10-31`, 6)]: 'Alla helgons dag',
    [`${y}-12-24`]: 'Julafton',
    [`${y}-12-25`]: 'Juldagen',
    [`${y}-12-26`]: 'Annandag jul',
    [`${y}-12-31`]: 'Nyårsafton',
  };
  return days;
}

export function dayOffName(date) {
  return swedishDaysOff(Number(date.slice(0, 4)))[date] || null;
}

// Monday of Christmas week (the week with 24 Dec) through 6 January.
export function inChristmasStretch(date) {
  const y = Number(date.slice(0, 4));
  const xmas = `${y}-12-24`;
  const monday = addDays(xmas, -(((parse(xmas).getUTCDay() || 7) - 1)));
  return date >= monday || date <= `${y}-01-06`;
}

// What the calendar says about a date: null, or { kind: 'red' | 'stretch', name? }
export function holidayOn(date) {
  const name = dayOffName(date);
  if (name) return { kind: 'red', name };
  if (inChristmasStretch(date)) return { kind: 'stretch' };
  return null;
}

// ---------- notices on the page ----------

const CLOSED = /(stängt|stänger\b|julledig|julstängt|semesterstängt|ledigt\b|closed\b|we'?re closed|holiday closure|vi ses igen|see you (again )?in|öppnar igen|åter(öppnar)?\s+(den\s+)?\d|reopen|back on \w+ \d|god jul|gott nytt år|merry christmas|happy new year)/i;
// A notice about something other than lunch today: opening hours, weekends, a menu button.
const NOT_TODAY = /(helg(erna)?\b|weekend|lördag|söndag|saturday|sunday|öppettider|opening hours|julbord|julmiddag|christmas (dinner|party|menu))/i;
// Without a holiday word or a date, "stängt" somewhere on a page is too weak to trust.
const HOLIDAY_WORD = /(jul|christmas|nyår|new year|påsk|easter|midsommar|midsummer|semester|holiday|helgdag|röd dag)/i;
const MONTHS = { jan: 1, januari: 1, january: 1, feb: 2, februari: 2, february: 2, mar: 3, mars: 3, march: 3, apr: 4, april: 4, maj: 5, may: 5, jun: 6, juni: 6, june: 6, jul: 7, juli: 7, july: 7, aug: 8, augusti: 8, august: 8, sep: 9, sept: 9, september: 9, okt: 10, oct: 10, oktober: 10, october: 10, nov: 11, november: 11, dec: 12, december: 12 };
const MONTH_RE = Object.keys(MONTHS).sort((a, b) => b.length - a.length).join('|');

// One short line that says the place is closed: "STÄNGT - GOD JUL", "Julledigt vi ses igen…".
export function isClosedNotice(text) {
  const t = String(text || '').trim();
  if (!t || t.length > 160) return false;
  return CLOSED.test(t) && !NOT_TODAY.test(t);
}

// A closed notice strong enough to trust anywhere on a page (not only where a dish would be).
export function isHolidayNotice(text) {
  return isClosedNotice(text) && (HOLIDAY_WORD.test(text) || !!reopenDate(text, '2000-01-01'));
}

// The date a notice says they're back, as YYYY-MM-DD on or after today; null if none.
// "(11 januari)", "11th of january", "11 jan", "åter 7/1", "January 11".
export function reopenDate(text, today) {
  const t = String(text || '').toLowerCase();
  let d, m;
  let r = t.match(new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th|:e|:a)?\\.?\\s+(?:of\\s+)?(${MONTH_RE})\\b`));
  if (r) { d = Number(r[1]); m = MONTHS[r[2]]; }
  if (!r && (r = t.match(new RegExp(`\\b(${MONTH_RE})\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b`)))) { m = MONTHS[r[1]]; d = Number(r[2]); }
  if (!r && (r = t.match(/\b(\d{1,2})\/(\d{1,2})\b/))) { d = Number(r[1]); m = Number(r[2]); }
  if (!d || !m || d > 31 || m > 12) return null;
  const y = Number(today.slice(0, 4));
  for (const year of [y, y + 1]) {
    const s = iso(utc(year, m, d));
    if (s >= today) return s;
  }
  return null;
}

// Look through a page's lines for a holiday notice; the first one wins.
export function findHolidayNotice(lines, today) {
  const line = lines.find((l) => isHolidayNotice(l));
  return line ? { note: line.trim(), until: reopenDate(line, today) } : null;
}

// Today's dishes as read: if most of them are closed notices, the place is closed today
// and the rest (weekly dishes like "Veckans") goes too. Otherwise just drop stray notices
// and placeholder dashes ("--"), so "STÄNGT!" or "--" is never shown as a dish.
export function splitNotices(items, today) {
  const bare = (t) => String(t || '').replace(/^[^:]{2,30}:\s+/, '').trim();
  const placeholder = (t) => /^[\s\-–—.·*]*$/.test(bare(t));
  const notices = items.filter((i) => isClosedNotice(bare(i.text)));
  const real = items.filter((i) => !placeholder(i.text) && !isClosedNotice(bare(i.text)));
  if (notices.length && notices.length >= real.length) {
    const note = bare(notices[0].text);
    return { closed: { note, until: reopenDate(note, today) }, items: [] };
  }
  return { closed: null, items: real };
}
