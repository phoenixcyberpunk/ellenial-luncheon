// node tests/ai-read.mjs — checks that the AI fallback's answers are only trusted when the
// page itself backs them up. No AI is called: answers are written here by hand.
import { readFile } from 'node:fs/promises';
import { verify, dateProof, aiRead } from '../scripts/ai-read.mjs';

let failed = 0;
const check = (name, ok) => { if (!ok) failed++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}`); };
const throws = (fn) => { try { fn(); return false; } catch { return true; } };

// Kooperativet's page from 15 Dec 2026 (English labels), as plain lines
const html = await readFile(new URL('./fixtures/kooperativet-2026-12-15/kooperativet.html', import.meta.url), 'utf8');
const page = html.replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ').replace(/<\/(p|div|h\d)>/gi, '\n').replace(/<[^>]+>/g, ' ')
  .replace(/&amp;/g, '&').replace(/&#x27;|&#39;/g, "'").replace(/[ \t]+/g, ' ');
const TUE = '2026-12-15';
const schnitzel = page.match(/Kooperativets Schnitzel[^\n]*/)[0].trim();
const samosa = page.match(/Palak samosa[^\n]*/)[0].trim();
const honest = { found: true, dateEvidence: 'Week:51', dayHeading: 'Tuesday', dishes: [{ category: 'Kött', text: schnitzel }, { category: 'Vegetarisk', text: samosa }] };

{
  const r = verify(honest, page, TUE);
  check('Honest answer is trusted', r.items.length === 2);
  check('Veg category gives Veg', r.items[1].diet === 'veg' && !r.items[0].diet);
  check('Category is kept as a label', r.items[0].text.startsWith('Kött: Kooperativets Schnitzel'));
}
check('Invented dish is dropped', verify({ ...honest, dishes: [...honest.dishes, { category: 'Kött', text: 'Kooperativets Schnitzel med pommes' }] }, page, TUE).items.length === 2);
check('Mostly invented answer is thrown away', throws(() => verify({ ...honest, dishes: [honest.dishes[0], { text: 'Pannkakor med sylt' }, { text: 'Ärtsoppa' }] }, page, TUE)));
check('Reworded dish is not trusted', throws(() => verify({ ...honest, dishes: [{ category: 'Kött', text: 'Schnitzel of farm pork with brown butter' }] }, page, TUE)));
check('Category not on the page is not trusted', throws(() => verify({ ...honest, dishes: [{ category: 'Gris', text: schnitzel }] }, page, TUE)));
check('Last week is not today (same page, a week later)', throws(() => verify(honest, page, '2026-12-22')));
check("Another weekday's heading is refused", throws(() => verify({ ...honest, dayHeading: 'Friday' }, page, TUE)));
check('Date proof must be on the page', throws(() => verify({ ...honest, dateEvidence: 'Vecka 51' }, page, TUE)));
check('"found: false" gives no menu', throws(() => verify({ found: false, why: 'block page' }, page, TUE)));
check('No answer gives no menu', throws(() => verify(null, page, TUE)));

check('Proof: "Idag"', dateProof('Idag', TUE) === 'today');
check('Proof: "15/12"', dateProof('Tisdag 15/12', TUE) === 'date');
check('Proof: "15 december"', dateProof('Tisdag 15 december', TUE) === 'date');
check('Proof: "December 15"', dateProof('Tuesday, December 15', TUE) === 'date');
check('Proof: "v. 51"', dateProof('Lunch v. 51', TUE) === 'week');
check('Proof: "Vecka 50" is not this week', dateProof('Vecka 50', TUE) === null);
check('Proof: "5/12" is not 15/12', dateProof('5/12', TUE) === null);
check('Proof: weekday alone proves nothing', dateProof('Tisdag', TUE) === null);

// Whole path with a stand-in for AI Gateway
{
  const fake = async (url, init) => {
    const body = JSON.parse(init.body);
    const ok = url.includes('ai-gateway.vercel.sh') && init.headers.Authorization === 'Bearer test' && body.messages[1].content.includes('Kooperativets Schnitzel');
    return { ok: true, json: async () => ({ choices: [{ message: { content: ok ? `Here you go:\n${JSON.stringify(honest)}` : '{}' } }] }) };
  };
  const r = await aiRead({ name: 'Kooperativet', pageText: page, today: TUE, fetchImpl: fake, apiKey: 'test' });
  check('aiRead: sends the page, parses and verifies the answer', r.items.length === 2);
  let off = false;
  try { await aiRead({ name: 'x', pageText: page, today: TUE, apiKey: '' }); } catch (e) { off = /no AI_GATEWAY_API_KEY/.test(e.message); }
  check('aiRead: off without a key', off);
  let bad = false;
  try { await aiRead({ name: 'x', pageText: page, today: TUE, apiKey: 't', fetchImpl: async () => ({ ok: false, status: 401, text: async () => 'no' }) }); } catch (e) { bad = /401/.test(e.message); }
  check('aiRead: HTTP errors are reported', bad);
}

console.log(failed ? `\n${failed} failed` : '\nAll passed');
process.exit(failed ? 1 : 0);
