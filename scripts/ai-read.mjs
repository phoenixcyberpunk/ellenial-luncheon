// Ellenial Lunch: AI fallback for a menu the normal reader couldn't read.
//
// Used only when a restaurant's page loaded but its reader failed (a redesign, new wording,
// another language). The page's text goes to a small AI model through Vercel AI Gateway,
// which answers with today's dishes. Nothing it says is trusted on its own:
//   - every dish (and its category) must appear word for word on the page, so nothing
//     can be invented; if more than a third of its dishes don't, the whole answer is thrown away
//   - its proof of the date must appear word for word on the page and must name this week
//     (vecka/week + this week's number), today's date, or "idag"/"today"
//   - unless the proof is today's date or "idag"/"today", the day heading it used must be
//     on the page and be today's weekday
// Any doubt means no menu: the card then keeps the last menu with its date, as before.
// Needs AI_GATEWAY_API_KEY. Costs well under 1 öre a read (Claude Haiku 5.5, about 10k tokens).

const ENDPOINT = 'https://ai-gateway.vercel.sh/v1/chat/completions';
const MODEL = process.env.LUNCHEON_AI_MODEL || 'anthropic/claude-haiku-5.5';
const MAX_CHARS = 60000;

const DAYS = [['söndag', 'sunday'], ['måndag', 'monday'], ['tisdag', 'tuesday'], ['onsdag', 'wednesday'], ['torsdag', 'thursday'], ['fredag', 'friday'], ['lördag', 'saturday']];
const MONTHS = [['januari', 'january', 'jan'], ['februari', 'february', 'feb'], ['mars', 'march', 'mar'], ['april', 'april', 'apr'], ['maj', 'may', 'maj'], ['juni', 'june', 'jun'], ['juli', 'july', 'jul'], ['augusti', 'august', 'aug'], ['september', 'september', 'sep'], ['oktober', 'october', 'okt'], ['november', 'november', 'nov'], ['december', 'december', 'dec']];

export const norm = (s) => String(s || '')
  .toLowerCase()
  .replace(/[​-‍﻿]/g, '')
  .replace(/[”“"„«»]/g, '"').replace(/[’‘`´]/g, "'")
  .replace(/[–—‑]/g, '-')
  .replace(/\s+/g, ' ')
  .trim();

function isoWeek(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d));
  const day = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - day);
  const y0 = new Date(Date.UTC(t.getUTCFullYear(), 0, 1));
  return Math.ceil(((t - y0) / 864e5 + 1) / 7);
}

function weekdayOf(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

// Does this bit of page text prove it's about today?
export function dateProof(evidence, today) {
  const e = norm(evidence);
  const [, m, d] = today.split('-').map(Number);
  if (/\b(idag|today)\b/.test(e)) return 'today';
  if (e.includes(today)) return 'date';
  const day = String(d);
  if (new RegExp(`\\b0?${day}[/.]0?${m}\\b`).test(e)) return 'date';
  if (MONTHS[m - 1].some((name) => new RegExp(`\\b0?${day}(:e|:a|st|nd|rd|th)?\\.?\\s+${name}\\b`).test(e) || new RegExp(`\\b${name}\\s+0?${day}\\b`).test(e))) return 'date';
  const wk = e.match(/\b(?:vecka|week|v\.?|w\.?)\s*:?\s*(\d{1,2})\b/);
  if (wk && Number(wk[1]) === isoWeek(today)) return 'week';
  return null;
}

// Checks the model's answer against the page. Returns { items } or throws with the reason.
export function verify(answer, pageText, today, vegWords = /^veg|vegetar|vegan|växtbas|plant.?based/i) {
  if (!answer || answer.found !== true) throw new Error(`AI found no menu for today${answer && answer.why ? ` (${String(answer.why).slice(0, 120)})` : ''}`);
  const page = norm(pageText);
  // A category must be a heading of its own on the page (a whole line, or the start of one)
  const lines = String(pageText || '').split('\n').map(norm).filter(Boolean);
  const isHeading = (c) => lines.some((l) => l === c || l.startsWith(`${c} `) || l.startsWith(`${c}:`));
  const evidence = String(answer.dateEvidence || '');
  if (!evidence || !page.includes(norm(evidence))) throw new Error('AI date proof is not on the page');
  const proof = dateProof(evidence, today);
  if (!proof) throw new Error(`AI date proof "${evidence.slice(0, 60)}" doesn't name today or this week`);
  if (proof === 'week') {
    const heading = norm(answer.dayHeading);
    if (!heading || !page.includes(heading)) throw new Error('AI day heading is not on the page');
    const want = DAYS[weekdayOf(today)];
    if (!want.some((w) => new RegExp(`\\b${w}\\b`).test(heading))) throw new Error(`AI picked "${answer.dayHeading}", not today's weekday`);
  }
  const dishes = Array.isArray(answer.dishes) ? answer.dishes : [];
  const ok = [];
  for (const d of dishes) {
    const text = String(d && d.text || '').trim();
    const category = String(d && d.category || '').trim();
    if (!text || !page.includes(norm(text))) continue;
    if (category && !isHeading(norm(category))) continue;
    const label = category ? `${category.charAt(0).toUpperCase()}${category.slice(1).toLowerCase()}: ` : '';
    const veg = vegWords.test(category) || /\b(vegan|vegetari\w*|veg)\b/i.test(text);
    ok.push(veg ? { text: `${label}${text}`, diet: 'veg' } : { text: `${label}${text}` });
  }
  if (!ok.length) throw new Error('none of the AI dishes are on the page word for word');
  if (ok.length * 3 < dishes.length * 2) throw new Error(`only ${ok.length} of ${dishes.length} AI dishes are on the page; not trusted`);
  return { items: ok, proof };
}

const INSTRUCTIONS = (name, today) => {
  const dow = weekdayOf(today);
  return `You read lunch menus for a free website. Below is the text of the web page of the restaurant "${name}" in Gothenburg, Sweden.
Today is ${DAYS[dow][1]} ${today} (Swedish: ${DAYS[dow][0]}), ISO week ${isoWeek(today)}.

Find the dishes served for lunch TODAY. Rules:
- Copy every dish text EXACTLY as it appears on the page, character for character. Never translate, shorten, fix or combine text. If a dish's name and description are on separate lines, give the longer description line only.
- "category" is the heading the dish sits under on the page (like "Kött", "Fisk", "Vegetarisk", "Veckans"), copied exactly, or "" if none.
- Include dishes served all week (weekly specials) when the page says they apply today.
- "dateEvidence": copy EXACTLY the shortest bit of page text that proves the menu is for this week or today, such as "Vecka 51", "Week:51", "15/12" or "Idag".
- "dayHeading": copy EXACTLY the heading of today's day section, such as "Tisdag" or "Tuesday", or "" if the menu is not split by day.
- If the page shows no menu for today (an older week, closed, a block page, unclear), answer found false. Never guess.

Answer with JSON only, no other text:
{"found": true|false, "why": "short reason if not found", "dateEvidence": "...", "dayHeading": "...", "dishes": [{"category": "...", "text": "..."}]}`;
};

export async function aiRead({ name, pageText, today, fetchImpl = fetch, apiKey = process.env.AI_GATEWAY_API_KEY }) {
  if (!apiKey) throw new Error('AI fallback off (no AI_GATEWAY_API_KEY)');
  const text = pageText.length > MAX_CHARS ? pageText.slice(0, MAX_CHARS) : pageText;
  const res = await fetchImpl(ENDPOINT, {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: MODEL,
      temperature: 0,
      max_tokens: 3000,
      messages: [
        { role: 'system', content: INSTRUCTIONS(name, today) },
        { role: 'user', content: `PAGE TEXT:\n${text}` },
      ],
    }),
    signal: AbortSignal.timeout(60000),
  });
  if (!res.ok) throw new Error(`AI Gateway HTTP ${res.status} ${(await res.text()).slice(0, 160)}`);
  const data = await res.json();
  const raw = data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content || '';
  const json = String(raw).match(/\{[\s\S]*\}/);
  if (!json) throw new Error('AI answer was not JSON');
  let answer;
  try { answer = JSON.parse(json[0]); } catch { throw new Error('AI answer was not valid JSON'); }
  return verify(answer, text, today);
}
