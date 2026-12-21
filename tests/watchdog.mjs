// Tests for the watchdog's decisions. Run: node tests/watchdog.mjs
import { assess, stockholmNow } from '../scripts/watchdog.mjs';

let failed = 0;
const t = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ` (got ${JSON.stringify(got)}, want ${JSON.stringify(want)})`}`);
};
const D = '2026-11-23';
const mon = (time) => ({ date: D, time, weekday: 1 });
const place = (o) => ({ id: 'x', name: 'X', url: 'https://x', kind: 'daily', menuDate: D, items: [{}], ...o });
const states = (prev, cur, now) => assess({ places: prev }, { places: cur }, now).map((v) => v.state);

t('fresh menu -> ok', states([], [place({})], mon('09:00')), ['ok']);
t('fixed places ignored', states([], [place({ kind: 'fixed' })], mon('12:00')), []);
t('first 404 -> wait', states([place({})], [place({ menuDate: '2026-11-20', problem: `${D}: HTTP 404` })], mon('08:00')), []);
t('404 twice -> alert', states([place({ problem: `${D}: HTTP 404` })], [place({ menuDate: '2026-11-20', problem: `${D}: HTTP 404` })], mon('08:00')), ['alert']);
t('404 yesterday + today -> wait', states([place({ problem: '2026-11-20: HTTP 404' })], [place({ problem: `${D}: HTTP 404` })], mon('08:00')), []);
t('no menu yet 10:37 -> wait', states([], [place({ menuDate: '2026-11-20', problem: `${D}: page read, but no menu for today` })], mon('10:37')), []);
t('no menu 11:07 -> alert', states([], [place({ menuDate: '2026-11-20', problem: `${D}: page read, but no menu for today` })], mon('11:07')), ['alert']);
t('no menu twice is not a hard error', states([place({ problem: `${D}: page read, but no menu for today` })], [place({ problem: `${D}: page read, but no menu for today` })], mon('09:07')), []);
t('weekend, no menu -> nothing', states([], [place({ menuDate: '2026-11-20' })], { date: '2026-11-28', time: '12:00', weekday: 6 }), []);
t('Bistrot case (future date kept) 11:07 -> alert', states([], [place({ menuDate: '2026-11-27', problem: `${D}: page read, but no menu for today` })], mon('11:07')), ['alert']);
t('Masala case: today\'s menu kept, one HTTP 500 at 17:43 -> wait', states([place({})], [place({ problem: `${D}: HTTP 500` })], mon('17:43')), []);
t('today\'s menu kept, one landmark miss after 11:00 -> wait', states([place({})], [place({ problem: `${D}: page read, but no menu for today` })], mon('11:37')), []);
t('today\'s menu kept, HTTP 500 twice -> alert', states([place({ problem: `${D}: HTTP 500` })], [place({ problem: `${D}: HTTP 500` })], mon('17:43')), ['alert']);
t('alert text never says "No menu" when today\'s menu is there', assess({ places: [place({ problem: `${D}: HTTP 500` })] }, { places: [place({ problem: `${D}: HTTP 500` })] }, mon('17:43'))[0].reason.startsWith('No menu'), false);
t('AI fallback read today\'s menu -> auto, not alert', states([place({ problem: `${D}: no day sections found` })], [place({ readBy: 'ai', autoRead: `${D}: no day sections found` })], mon('08:20')), ['auto']);
t('AI read reason passed on', assess({ places: [] }, { places: [place({ readBy: 'ai', autoRead: `${D}: no day sections found` })] }, mon('08:20'))[0].reason, 'no day sections found');
t('normal reader back -> ok', states([place({ readBy: 'ai' })], [place({})], mon('09:20')), ['ok']);
t('AI menu from yesterday, reader failing twice -> alert', states([place({ menuDate: '2026-11-20', readBy: 'ai', problem: `${D}: HTTP 404` })], [place({ menuDate: '2026-11-20', readBy: 'ai', problem: `${D}: HTTP 404` })], mon('08:20')), ['alert']);
// Closed and holidays (Christmas 2026)
const X = '2026-12-21';
const xmas = (time, date = X, weekday = 1) => ({ date, time, weekday });
t('closed notice -> closed, not alert', states([place({ menuDate: X, items: [], closed: { note: 'Julledigt', since: X, until: '2027-01-11' } })], [place({ menuDate: X, items: [], closed: { note: 'Julledigt', since: X, until: '2027-01-11' } })], xmas('11:20')), ['closed']);
t('closed past their date -> alert', states([], [place({ menuDate: '2027-01-12', items: [], closed: { note: 'Julledigt', since: X, until: '2027-01-11' } })], xmas('08:20', '2027-01-12', 2)), ['alert']);
t('closed on the day they said they reopen -> still closed', states([], [place({ menuDate: '2027-01-11', items: [], closed: { note: 'Julledigt', since: X, until: '2027-01-11' } })], xmas('08:20', '2027-01-11', 1)), ['closed']);
t('closed, no date, 4 weeks -> alert', states([], [place({ menuDate: '2027-01-19', items: [], closed: { note: 'Stängt', since: X } })], xmas('08:20', '2027-01-19', 2)), ['alert']);
t('closed note from yesterday, nothing today -> not closed', states([], [place({ menuDate: '2026-12-18', items: [], closed: { note: 'Stängt', since: '2026-12-18' } })], xmas('11:20')), ['alert']);
t('holiday, landmark missing twice -> holiday', states([place({ menuDate: null, problem: `${X}: "LUNCH PRICE" heading not found`, holiday: { date: X, kind: 'stretch' } })], [place({ menuDate: null, problem: `${X}: "LUNCH PRICE" heading not found`, holiday: { date: X, kind: 'stretch' } })], xmas('07:20')), ['holiday']);
t('holiday, old menu after 11:00 -> holiday', states([], [place({ menuDate: '2026-12-17', problem: `${X}: page read, but no menu for today`, holiday: { date: X, kind: 'stretch' } })], xmas('11:20')), ['holiday']);
t('stale holiday mark from yesterday -> normal rules', states([], [place({ menuDate: '2026-12-17', problem: `${X}: page read, but no menu for today`, holiday: { date: '2026-12-18', kind: 'stretch' } })], xmas('11:20')), ['alert']);
t('holiday but today\'s menu -> ok', states([], [place({ menuDate: X, holiday: { date: X, kind: 'stretch' } })], xmas('11:20')), ['ok']);
t('stockholm time', stockholmNow(new Date('2026-11-23T10:07:00Z')), { date: D, time: '11:07', weekday: 1 });

console.log(failed ? `${failed} failed` : 'All passed');
process.exit(failed ? 1 : 0);
