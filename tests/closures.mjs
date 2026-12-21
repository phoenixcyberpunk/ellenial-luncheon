// Tests for closed notices and the holiday calendar. Run: node tests/closures.mjs
import { swedishDaysOff, holidayOn, inChristmasStretch, isClosedNotice, isHolidayNotice, reopenDate, splitNotices } from '../scripts/closures.mjs';

let failed = 0;
const t = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ` (got ${JSON.stringify(got)}, want ${JSON.stringify(want)})`}`);
};

// Calendar (checked against Skatteverket's / almanackan's dates)
const d27 = swedishDaysOff(2027);
t('Långfredagen 2027', d27['2027-03-26'], 'Långfredagen');
t('Annandag påsk 2027', d27['2027-03-29'], 'Annandag påsk');
t('Kristi himmelsfärd 2027', d27['2027-05-06'], 'Kristi himmelsfärd');
t('Midsommarafton 2027', d27['2027-06-25'], 'Midsommarafton');
t('Midsommarafton 2026', swedishDaysOff(2026)['2026-06-19'], 'Midsommarafton');
t('Alla helgons dag 2026', swedishDaysOff(2026)['2026-10-31'], 'Alla helgons dag');
t('Julafton is a day off', holidayOn('2026-12-24'), { kind: 'red', name: 'Julafton' });
t('Monday of Christmas week starts the stretch', holidayOn('2026-12-21'), { kind: 'stretch' });
t('Friday before is ordinary', holidayOn('2026-12-18'), null);
t('Trettondagen is red', holidayOn('2027-01-06').kind, 'red');
t('7 January is ordinary again', holidayOn('2027-01-07'), null);
t('2027: Christmas Eve on a Friday, stretch from Monday 20 Dec', [inChristmasStretch('2027-12-19'), inChristmasStretch('2027-12-20')], [false, true]);
t('an ordinary Wednesday', holidayOn('2026-11-25'), null);

// Notices
t('STÄNGT - GOD JUL', isClosedNotice('STÄNGT - GOD JUL'), true);
t('STÄNGT!', isClosedNotice('STÄNGT!'), true);
t('Julledigt', isClosedNotice('Julledigt vi ses igen I Januari (11 januari)'), true);
t('Christmas closed (English)', isClosedNotice("Christmas closed - We'll see you in January (11th of january)"), true);
t('weekend hours are not a notice', isClosedNotice('Lördagar stängt'), false);
t('"stängt över helgerna" is not a notice', isClosedNotice('stängt över helgerna'), false);
t('menu button "Stäng" is not a notice', isClosedNotice('Meny Stäng'), false);
t('Julmiddag menu is not a notice', isClosedNotice('Julmiddag'), false);
t('a dish is not a notice', isClosedNotice('Pocherad kolja med räkor och brynt smör'), false);
t('plain "Stängt" alone is not trusted page-wide', isHolidayNotice('Stängt'), false);
t('holiday notice is trusted page-wide', isHolidayNotice('Julledigt vi ses igen I Januari (11 januari)'), true);

// Reopening dates
t('(11 januari)', reopenDate('Julledigt vi ses igen I Januari (11 januari)', '2026-12-21'), '2027-01-11');
t('11th of january', reopenDate("We'll see you in January (11th of january)", '2026-12-21'), '2027-01-11');
t('January 7', reopenDate('Back on January 7', '2026-12-21'), '2027-01-07');
t('åter 7/1', reopenDate('Stängt, åter 7/1', '2026-12-21'), '2027-01-07');
t('no date', reopenDate('STÄNGT - GOD JUL', '2026-12-21'), null);

// Today's dishes
const notice = (text) => ({ text });
t('all notices -> closed, weekly dish goes too', splitNotices([notice('Sallader: STÄNGT!'), notice('Kött: STÄNGT!'), notice('Veckans: Isterband · Dillstuvad potatis')], '2026-12-23'), { closed: { note: 'STÄNGT!', until: null }, items: [] });
t('stray notice dropped, dishes kept', splitNotices([notice('Kött: Schnitzel'), notice('Fisk: Kolja'), notice('Thai: STÄNGT')], '2026-12-22').items.length, 2);
t('"--" placeholders dropped', splitNotices([notice('--'), notice('Caesarsallad')], '2026-12-22').items, [{ text: 'Caesarsallad' }]);

console.log(failed ? `${failed} failed` : 'All passed');
process.exit(failed ? 1 : 0);
