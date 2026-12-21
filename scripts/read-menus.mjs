// Ellenial Lunch — morning menu reader.
//
// Reads each place's menu from the restaurant's own website and writes
// data/menus.json, which the main screen shows. Runs on weekday mornings
// (see .github/workflows/read-menus.yml). No dependencies: Node 20+.
//
// Rules:
// - Only today's menu (Stockholm time) counts as fresh. If a site still shows
//   last week's menu, we keep it but label it with the date it was for.
// - Only a real new menu replaces the one we have. If a site can't be read, or
//   shows nothing for today, we keep the last menu we had (up to a week old),
//   so the page can say "From Thursday · may have changed" instead of nothing.
// - The file only changes when a menu actually changes, so the repo isn't
//   flooded with empty commits.
//
// Test offline against saved pages:
//   LUNCHEON_FIXTURES=path/to/dir LUNCHEON_TODAY=2026-10-29 node scripts/read-menus.mjs
// (files in the dir are named <place id>.html)

import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { aiRead } from './ai-read.mjs';
import { withRetries, readAgainIfOdd, describePage } from './retry.mjs';
import { holidayOn, findHolidayNotice, splitNotices, isClosedNotice, reopenDate } from './closures.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = process.env.LUNCHEON_OUT || path.join(ROOT, 'data', 'menus.json');
const USER_AGENT = 'Mozilla/5.0 (compatible; EllenialLunch/0.1; +https://github.com/phoenixcyberpunk/ellenial-luncheon)';
const FIXTURES = process.env.LUNCHEON_FIXTURES || '';
// AI fallback (scripts/ai-read.mjs): only with a key, never in tests (LUNCHEON_NO_AI=1).
const AI_ON = !!process.env.AI_GATEWAY_API_KEY && !process.env.LUNCHEON_NO_AI;
const MASALA = JSON.parse(await readFile(path.join(ROOT, 'data', 'masala-menus.json'), 'utf8'));

// Kooperativet, Webflow layout from Dec 2026: one block per day (data-order="1".."5", Monday..Friday),
// inside it dish groups (<h3 class="dish-cat">, then one <p> per dish). Read by structure,
// not by words, so a change of language or wording ("vecka:51" → "Week:51", "Fredag" → "Friday")
// doesn't break it. Only the week number is read from text, in Swedish or English.
function kooperativetBlocks(html, today) {
  const starts = [...html.matchAll(/<div[^>]*\bdata-order="([1-7])"[^>]*class="day"[^>]*>|<div[^>]*class="day"[^>]*\bdata-order="([1-7])"[^>]*>/g)];
  if (!starts.length) return null;
  const text = htmlToLines(html).join('\n');
  const wk = text.match(/(?:^|\n)\s*(?:vecka|week|v\.?)\s*:?\s*(\d{1,2})\s*(?:\n|$)/i);
  if (!wk) throw Object.assign(new Error('week number not found'), { unexpectedPage: true, pageText: html });
  const week = Number(wk[1]);
  const want = weekday(today);
  const idx = starts.findIndex((m) => Number(m[1] || m[2]) === want);
  if (idx < 0) return { menuDate: null, items: [] };
  const block = html.slice(starts[idx].index, idx + 1 < starts.length ? starts[idx + 1].index : undefined);
  const items = [];
  for (const g of block.matchAll(/<div[^>]*class="dish-group"[^>]*>([\s\S]*?)(?=<div[^>]*class="dish-group"|$)/g)) {
    const field = (g[0].match(/data-field="([^"]*)"/) || [])[1] || '';
    const catHtml = (g[1].match(/<h\d[^>]*class="dish-cat"[^>]*>([\s\S]*?)<\/h\d>/) || [])[1];
    if (!catHtml) continue;
    const category = clean(decodeEntities(catHtml.replace(/<[^>]+>/g, ' ')));
    const diet = VEG_WORDS.test(category) || VEG_WORDS.test(field) ? 'veg' : undefined;
    // the dishes are the paragraphs inside the group's rich-text box, which holds nothing else
    const rt = (g[1].match(/<div[^>]*class="dish-rt[^"]*"[^>]*>([\s\S]*?)<\/div>/) || [])[1] || '';
    const paras = [...rt.matchAll(/<p[^>]*>([\s\S]*?)<\/p>/g)]
      .map((m) => clean(decodeEntities(m[1].replace(/<[^>]+>/g, ' ')).replace(/[​-‍﻿]/g, '')))
      .filter(Boolean);
    const dishes = [];
    let pending = '';
    for (const t of paras) {
      if (/^(chili|stark|spicy)\b[\s:]*\d\s*\/\s*\d$/i.test(t) && dishes.length) { dishes[dishes.length - 1] += ` · ${t}`; continue; }
      if (pending) { dishes.push(`${pending} · ${t}`); pending = ''; continue; }
      if (t.split(' ').length <= 4 && !/[–,.!]/.test(t)) { pending = t; continue; }
      dishes.push(t);
    }
    if (pending) dishes.push(pending);
    for (const d of dishes) {
      const t = d.replace(/^[”"“]([^”"“]+)[”"“]\s+/, '$1 · ').replace(/[”"“]/g, '');
      items.push({ text: clean(`${titleCase(category)}: ${t}`), diet });
    }
  }
  if (!items.length) throw Object.assign(new Error('day found but no dishes'), { unexpectedPage: true, pageText: html });
  return { menuDate: dateInWeek(today, week, want), items };
}

// Kooperativet, layout from Dec 2026: "vecka:51", then per day "05" / "Fredag" / "+",
// categories in plain case ("Kött", "Veckans Special"), each followed by its dish(es).
// A dish can be a short title on one line and its description on the next.
const KOOP_CATEGORIES = /^(sallader|salads?|veckans special|special of the week|weekly special|special|kött|meat|fisk|fish|världen|world|thai|indiskt?|indian|vegetarisk|vegetarian|veg|vegan)$/i;
function kooperativetNewLayout(rawLines, today) {
  const lines = rawLines.map((l) => l.replace(/[\u200b-\u200d\ufeff]/g, '').trim()).filter(Boolean);
  const wk = lines.find((l) => /^(vecka|week)\s*:?\s*\d{1,2}$/i.test(l));
  if (!wk) throw new Error('no day sections found');
  const week = Number(wk.match(/\d+/)[0]);
  const days = [];
  lines.forEach((l, i) => {
    const dow = dayOf(l);
    if (dow >= 1 && dow <= 5 && /^0[1-5]$/.test(lines[i - 1] || '')) days.push({ i, dow });
  });
  if (!days.length) throw new Error('no day sections found');
  const sec = days.find((d) => d.dow === weekday(today));
  if (!sec) return { menuDate: null, items: [] };
  const next = days.find((d) => d.i > sec.i);
  let end = next ? next.i - 1 : lines.length;
  const stop = lines.findIndex((l, i) => i > sec.i && /^(\((info|event)|(sedan|since) \d{4}\b|kontakt$)/i.test(l));
  if (stop > -1 && stop < end) end = stop;

  const items = [];
  let category = '';
  let pending = ''; // a short title waiting for its description
  const flush = () => { if (pending) { push(pending); pending = ''; } };
  const push = (text) => {
    if (!category) return;
    const diet = VEG_WORDS.test(category) ? 'veg' : undefined;
    const t = text.replace(/^[”"“]([^”"“]+)[”"“]\s+/, '$1 · ').replace(/[”"“]/g, '');
    items.push({ text: clean(`${titleCase(category)}: ${t}`), diet });
  };
  for (const l of lines.slice(sec.i + 1, end)) {
    if (l === '+') continue;
    if (KOOP_CATEGORIES.test(l)) { flush(); category = l; continue; }
    if (pending) { push(`${pending} · ${l}`); pending = ''; continue; }
    if (l.split(' ').length <= 4 && !/[–,.]/.test(l)) { pending = l; continue; }
    push(l);
  }
  flush();
  if (!items.length) throw new Error('day found but no dishes');
  return { menuDate: dateInWeek(today, week, sec.dow), items };
}

// ---------- dates (always Stockholm) ----------

const DAYS_EN = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const DAYS_SV = ['söndag', 'måndag', 'tisdag', 'onsdag', 'torsdag', 'fredag', 'lördag'];

// Restaurants switch between Swedish and English without warning (Kooperativet, 15 Dec 2026),
// so every reader understands both. dayOf("Tisdag") === dayOf("Tuesday") === 2; 0 = Sunday, -1 = not a day.
function dayOf(word) {
  const w = String(word || '').toLowerCase().replace(/[:.]$/, '').trim();
  const sv = DAYS_SV.indexOf(w);
  return sv > -1 ? sv : DAYS_EN.indexOf(w);
}
// "Vecka 51", "vecka:51", "Week 51", "Week:51", "v.51", "Meny vecka 51", "Menu week 51"
const WEEK_HEADING = /^(?:meny|menu|lunch)?\s*(?:vecka|week|v\.?)\s*:?\s*(\d{1,2})\b/i;

function stockholmToday() {
  if (process.env.LUNCHEON_TODAY) return process.env.LUNCHEON_TODAY;
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Stockholm', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}

function dateParts(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

function toIso(date) {
  return date.toISOString().slice(0, 10);
}

function daysBetween(fromIso, toIso) {
  if (!fromIso) return Infinity;
  return Math.round((dateParts(toIso) - dateParts(fromIso)) / 86400000);
}

function weekday(iso) {
  return dateParts(iso).getUTCDay(); // 0 = Sunday
}

function isoWeek(iso) {
  const d = dateParts(iso);
  const day = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  return Math.ceil(((d - yearStart) / 86400000 + 1) / 7);
}

// The date of a given weekday (1 = Monday) in a given ISO week, close to today.
function dateInWeek(todayIso, week, dow) {
  const today = dateParts(todayIso);
  const monday = new Date(today);
  monday.setUTCDate(today.getUTCDate() - ((today.getUTCDay() || 7) - 1));
  const shiftWeeks = week - isoWeek(todayIso);
  const d = new Date(monday);
  d.setUTCDate(monday.getUTCDate() + shiftWeeks * 7 + (dow - 1));
  return toIso(d);
}

// ---------- html to lines ----------

function decodeEntities(s) {
  const named = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', aring: 'å', Aring: 'Å', auml: 'ä', Auml: 'Ä', ouml: 'ö', Ouml: 'Ö', eacute: 'é', Eacute: 'É', ldquo: '“', rdquo: '”', lsquo: '‘', rsquo: '’', hellip: '…', egrave: 'è', uuml: 'ü' };
  return s
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&([a-z]+);/gi, (m, n) => (n in named ? named[n] : m));
}

function htmlToLines(html) {
  let s = html
    .replace(/<(script|style|noscript|svg|template)[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h\d|tr|section|article|span|ul|ol|header|footer)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ');
  s = decodeEntities(s);
  return s.split('\n')
    .map((l) => l.replace(/[\s ]+/g, ' ').trim())
    .filter(Boolean);
}

const clean = (s) => s.replace(/\s+/g, ' ').replace(/\s+([,.])/g, '$1').trim();

// Minimal CSV reader (quoted fields, doubled quotes, newlines inside quotes).
function parseCsv(text) {
  const rows = []; let row = []; let field = ''; let q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') q = false;
      else field += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field); rows.push(row); row = []; field = '';
    } else field += c;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  return rows;
}

const VEG_WORDS = /^veg|vegetar|vegan|växtbas|plant.?based/i;

// ---------- readers: one per site ----------
// Each returns { menuDate, items: [{ text, diet? }] } or throws.

const readers = {
  // Compass Group pages embed the week's menu as JSON (window.__INITIAL_MENU__).
  compass(html, today) {
    const m = html.match(/__INITIAL_MENU__\s*=\s*/);
    if (!m) throw new Error('menu data not found on page');
    const data = parseJsonAt(html, m.index + m[0].length);
    const days = (data.weekMenu && data.weekMenu.menus) || [];
    let day = days.find((d) => (d.date || '').slice(0, 10) === today);
    if (!day && data.dayMenu && (data.dayMenu.date || '').slice(0, 10) === today) day = data.dayMenu;
    if (!day) {
      // fall back to the latest earlier day that has a menu, labelled with its date
      day = days.filter((d) => d.html && (d.date || '').slice(0, 10) < today).pop();
    }
    if (!day || !day.html) return { menuDate: null, items: [] };
    const items = [];
    for (const block of day.html.split(/<\/p>|<br\s*\/?>\s*&nbsp;\s*<br\s*\/?>/i)) {
      // Swedish line is in <strong>Station:</strong> text; the English line is in <em>
      const sv = block.replace(/<em>[\s\S]*?<\/em>/gi, '');
      const lines = htmlToLines(sv);
      const joined = clean(lines.join(' '));
      if (!joined) continue;
      const sm = joined.match(/^([A-Za-zÅÄÖåäö]+):\s*(.+)$/);
      if (sm) {
        const station = sm[1];
        items.push({ text: `${station}: ${clean(sm[2])}`, diet: /^earth$/i.test(station) ? 'veg' : undefined });
      } else {
        items.push({ text: joined });
      }
    }
    return { menuDate: day.date.slice(0, 10), items };
  },

  // Kooperativet: sections "Lunch Torsdag v44", category in capitals, then the dish.
  kooperativet(html, today) {
    const lines = htmlToLines(html);
    const heading = /^lunch\s+(måndag|tisdag|onsdag|torsdag|fredag|monday|tuesday|wednesday|thursday|friday)\s+(?:v\.?|week)\s*(\d{1,2})/i;
    const sections = [];
    lines.forEach((l, i) => {
      const m = l.match(heading);
      if (m) sections.push({ i, dow: dayOf(m[1]), week: Number(m[2]) });
    });
    if (!sections.length) return kooperativetBlocks(html, today) || kooperativetNewLayout(lines, today);
    const wanted = weekday(today);
    const sec = sections.find((s) => s.dow === wanted);
    if (!sec) return { menuDate: null, items: [] };
    const next = sections.find((s) => s.i > sec.i);
    let end = next ? next.i : lines.length;
    const stop = lines.findIndex((l, i) => i > sec.i && /^(kontakt|contact|vi är kooperativet|we are kooperativet)$/i.test(l));
    if (stop > -1 && stop < end) end = stop;

    // Lines are: a category in capitals ("KÖTT", "VÄRLDEN (Burgaren går att få med haloumi)"),
    // sometimes with a dish name on the same line ("VEG ” Udon Ramen”"), then the dish.
    const items = [];
    let category = '';
    let title = '';
    const unquote = (s) => s.replace(/[”"“]/g, '').replace(/\s+/g, ' ').trim();
    for (const raw of lines.slice(sec.i + 1, end)) {
      const l = raw.trim();
      if (!l || /^[–-]$/.test(l)) continue;
      const withoutNote = l.replace(/\(.*?\)/g, '').trim();
      if (withoutNote && withoutNote === withoutNote.toUpperCase() && /[A-ZÅÄÖ]{3}/.test(withoutNote)) {
        category = clean(withoutNote); title = '';
        continue;
      }
      const lead = l.match(/^([A-ZÅÄÖ]{3,}(?: [A-ZÅÄÖ]{3,})?)\s+(.+)$/);
      if (lead && lead[1].length <= 14 && !/[a-zåäö]/.test(lead[1])) {
        category = lead[1];
        const rest = lead[2];
        // a short dish name followed by its description on the next line
        if (unquote(rest).split(' ').length <= 4) { title = unquote(rest); continue; }
        if (/^[”"“]/.test(rest)) {
          const q = rest.match(/^[”"“]([^”"“]+)[”"“]\s*(.*)$/);
          if (q) { pushDish(q[2] ? `${q[1].trim()} · ${q[2]}` : q[1]); continue; }
        }
        pushDish(rest);
        continue;
      }
      pushDish(title ? `${title} · ${l}` : l);
      title = '';
    }
    function pushDish(text) {
      const diet = VEG_WORDS.test(category) ? 'veg' : undefined;
      const label = category ? `${titleCase(category)}: ` : '';
      items.push({ text: clean(label + unquote(text)), diet });
    }
    return { menuDate: dateInWeek(today, sec.week, sec.dow), items };
  },

  // Bistrot: "Meny vecka 44", weekly dishes, then "Måndag" … "Fredag" with title + description pairs.
  bistrot(html, today) {
    const lines = htmlToLines(html);
    const start = lines.findIndex((l) => WEEK_HEADING.test(l) && /^(meny|menu)/i.test(l));
    if (start < 0) throw new Error('week heading not found');
    const week = Number(lines[start].match(WEEK_HEADING)[1]);
    const dayIdx = {};
    lines.forEach((l, i) => {
      const k = dayOf(l);
      if (i > start && k >= 1 && k <= 5 && !(k in dayIdx)) dayIdx[k] = i;
    });
    const wanted = weekday(today);
    const dow = dayIdx[wanted] != null ? wanted : null;
    if (dow == null) return { menuDate: null, items: [] };
    const firstDay = Math.min(...Object.values(dayIdx));
    const nextDays = Object.values(dayIdx).filter((i) => i > dayIdx[dow]);
    const stopAt = lines.findIndex((l, i) => i > dayIdx[dow] && /^(adress|address|x)$/i.test(l));
    const end = Math.min(...nextDays, stopAt > -1 ? stopAt : lines.length);

    const items = [];
    pairUp(lines.slice(dayIdx[dow] + 1, end)).forEach((t) => items.push({ text: t }));

    // Weekly dishes (shown above the days): "Veckans: …" and "Vegetarisk Mån-Tis: …"
    const weekly = lines.slice(start + 1, firstDay);
    for (let i = 0; i < weekly.length; i++) {
      const l = weekly[i];
      const vm = l.match(/^(?:vegetarisk|vegetarian):?\s*([a-zåäö\-–]+)?\s*:?\s*(.*)$/i);
      if (/^(veckans|this week|weekly):/i.test(l)) {
        const desc = weekly[i + 1] && /–/.test(weekly[i + 1]) ? ` · ${weekly[i + 1]}` : '';
        items.push({ text: clean(l.replace(/^[^:]+:\s*/, 'Veckans: ') + desc) });
      } else if (vm && appliesToday(vm[1], wanted)) {
        let dish = clean(vm[2] || '');
        let desc = '';
        if (!dish && weekly[i + 1]) { dish = weekly[i + 1]; if (weekly[i + 2] && /–/.test(weekly[i + 2])) desc = ` · ${weekly[i + 2]}`; }
        else if (weekly[i + 1] && /–/.test(weekly[i + 1])) desc = ` · ${weekly[i + 1]}`;
        items.push({ text: clean(`${dish}${desc}`), diet: 'veg' });
      }
    }
    return { menuDate: dateInWeek(today, week, dow), items };
  },

  // District One (new site, Nov 2026): the lunch menu lives in a public Google Sheet that
  // their front page reads (lunch.js). We read the same sheet as CSV (places.json `source`).
  // Columns: Dag, Kategori, Rätt (SV), then EN/VI. A row "Vecka 48" gives the week;
  // "Hela veckan" rows apply every day. The Caesar salad is the same every day, so skipped.
  districtone(csv, today) {
    const rows = parseCsv(csv).map((r) => r.map((c) => clean(String(c || ''))));
    const weekRow = rows.find((r) => WEEK_HEADING.test(r[0] || ''));
    if (!weekRow) throw new Error('week row not found in the menu sheet');
    const week = Number(weekRow[0].match(WEEK_HEADING)[1]);
    const wanted = weekday(today);
    const items = [];
    for (const [day, category, dish] of rows) {
      const d = (day || '').toLowerCase();
      if (!dish || (dayOf(d) !== wanted && !/^(hela veckan|all week|whole week|every day|alla dagar)$/.test(d))) continue;
      if (/^(sallad|salad)$/i.test(category)) continue;
      items.push({ text: category ? `${category}: ${dish}` : dish, diet: VEG_WORDS.test(category) ? 'veg' : undefined });
    }
    if (!items.length) return { menuDate: null, items: [] };
    return { menuDate: dateInWeek(today, week, wanted), items };
  },

  // Masala Kitchen: four rotating weekly menus, published as images with no readable
  // text. We typed the four menus into data/masala-menus.json; the lunch page's
  // "Veckans Meny" tab shows this week's images, whose file names carry the menu
  // number (lunch-menu4-…, LM2-…). We read that number and pick the day's dishes.
  masala(html, today) {
    const tabs = html.search(/(Nästa Veckas Meny|Next Week'?s Menu|Veckans Meny|This Week'?s Menu)/i);
    if (tabs < 0) throw new Error('"Nästa Veckas Meny" tab not found');
    const numbers = [...html.slice(tabs).matchAll(/uploads\/[^"'\s)]*?(?:lunch-menu|LM)(\d)\b[^"'\s)]*\.svg/gi)].map((m) => m[1]);
    if (!numbers.length) throw new Error('no menu images found after the tabs');
    const thisWeek = numbers[0];
    const nextWeek = numbers.find((n) => n !== thisWeek);
    const expectedNext = String((Number(thisWeek) % 4) + 1);
    if (nextWeek && nextWeek !== expectedNext) console.warn(`masala: this week ${thisWeek}, next ${nextWeek} (expected ${expectedNext}); check the page`);
    const menu = MASALA.menus[thisWeek];
    if (!menu) throw new Error(`menu ${thisWeek} is not typed in`);
    const dow = weekday(today);
    const items = menu[String(dow)] || [];
    return { menuDate: items.length ? today : null, items, note: `Menu ${thisWeek} of 4 this week. ${MASALA.always}` };
  },

  // Pier 11 (Ericsson by Nordrest): "LUNCH PRICE", then Måndag … Fredag, each followed by
  // three dishes as name / sides / allergens ("Gluten • Lactose • Fish"). The page lists two
  // weeks and marks today with "Idag" under its weekday, so we read only that day. A dish is
  // vegetarian when its allergen line names no meat or fish.
  pier11(html, today) {
    const lines = htmlToLines(html);
    const start = lines.findIndex((l) => /^(lunch price|lunchpris)/i.test(l));
    if (start < 0) throw new Error('"LUNCH PRICE" heading not found');
    const idag = lines.findIndex((l, i) => i > start && /^(idag|today)$/i.test(l));
    if (idag < 0) return { menuDate: null, items: [] };
    if (dayOf(lines[idag - 1]) !== weekday(today)) return { menuDate: null, items: [] };
    const ALLERGENS = /^(gluten|lactose|laktos|eggs?|ägg|fish|fisk|soya|soja|nuts|nötter|sesame|sesam|peanuts|jordnötter|pork|fläsk|poultry|fågel|beef|nöt|mustard|senap|crustaceans|skaldjur|celery|selleri|lamb|lamm|molluscs|blötdjur|sulphites|lupin)(\s*•\s*[\wåäö]+)*$/i;
    const ANIMAL = /pork|fläsk|poultry|fågel|beef|\bnöt\b|fish|fisk|crustaceans|skaldjur|lamb|lamm|molluscs|blötdjur/i;
    const items = [];
    let buf = [];
    const flush = (allergens) => {
      const [name, ...sides] = buf;
      if (name) items.push({ text: clean(sides.length ? `${name} · ${sides.join(', ')}` : name), diet: allergens && !ANIMAL.test(allergens) ? 'veg' : undefined });
      buf = [];
    };
    for (const l of lines.slice(idag + 1)) {
      if (dayOf(l) > -1 || /^(klimato|climate|lunch (w|v)\.?\s*\d+|download pdf|ladda ner pdf)/i.test(l)) break;
      if (ALLERGENS.test(l)) flush(l);
      else buf.push(l);
    }
    flush(null);
    if (!items.length) return { menuDate: null, items: [] };
    return { menuDate: today, items };
  },

  // Cuckoo's Nest: "Vecka 44", then day names each followed by the dish, then "Veckans vegetariska".
  cuckoo(html, today) {
    const lines = htmlToLines(html);
    // Swedish first, then the same week in English; read whichever comes first, so it works
    // with either language alone too.
    const start = lines.findIndex((l) => WEEK_HEADING.test(l));
    if (start < 0) {
      // Closed weeks (Christmas 2026): "Vecka --" and a notice where the week number goes,
      // "Julledigt vi ses igen I Januari (11 januari)". Every day then says "--".
      const blank = lines.findIndex((l) => /^(vecka|week)\b\s*[-–—]*\s*$/i.test(l));
      const notice = blank > -1 && lines.slice(blank + 1, blank + 3).find((l) => isClosedNotice(l));
      if (notice) return { closed: { note: notice, until: reopenDate(notice, today) }, items: [] };
      throw new Error('week heading not found');
    }
    const week = Number(lines[start].match(WEEK_HEADING)[1]);
    const englishAt = lines.findIndex((l, i) => i > start && WEEK_HEADING.test(l));
    const block = lines.slice(start + 1, englishAt > -1 ? englishAt : lines.length);
    const wanted = weekday(today);
    const items = [];
    for (let i = 0; i < block.length; i++) {
      const k = dayOf(block[i]);
      if (k === wanted && block[i + 1]) items.push({ text: clean(block[i + 1]) });
      if (/^(veckans vegetariska|vegetarian of the week|weekly vegetarian|this week'?s vegetarian)$/i.test(block[i]) && block[i + 1]) items.push({ text: clean(block[i + 1]), diet: 'veg' });
    }
    if (!items.length) return { menuDate: null, items: [] };
    return { menuDate: dateInWeek(today, week, wanted), items };
  },
};

function appliesToday(range, dow) {
  if (!range) return true;
  const abbr = { mån: 1, tis: 2, ons: 3, tor: 4, tors: 4, fre: 5, mon: 1, tue: 2, tues: 2, wed: 3, thu: 4, thur: 4, thurs: 4, fri: 5 };
  const parts = range.toLowerCase().split(/[-–]/).map((p) => abbr[p.trim()]).filter(Boolean);
  if (!parts.length) return true;
  const from = parts[0], to = parts[parts.length - 1];
  return dow >= from && dow <= to;
}

// "Fetaostbiff" + "Tzatziki – Ratatouille" → "Fetaostbiff · Tzatziki – Ratatouille"
function pairUp(lines) {
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    const next = lines[i + 1];
    if (next && !/–/.test(l) && /–/.test(next)) { out.push(clean(`${l} · ${next}`)); i++; }
    else out.push(clean(l));
  }
  return out;
}

function titleCase(s) {
  return s.charAt(0) + s.slice(1).toLowerCase();
}

function parseJsonAt(s, from) {
  let depth = 0, inStr = false, esc = false;
  for (let i = from; i < s.length; i++) {
    const c = s[i];
    if (inStr) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === '"') inStr = false; continue; }
    if (c === '"') inStr = true;
    else if (c === '{') depth++;
    else if (c === '}') { depth--; if (depth === 0) return JSON.parse(s.slice(from, i + 1)); }
  }
  throw new Error('unterminated JSON');
}

// ---------- fetching ----------

async function getPage(place) {
  if (FIXTURES) return readFile(path.join(FIXTURES, `${place.id}.html`), 'utf8');
  return withRetries(async () => {
    // `source` = where the menu data lives, when that isn't the page people visit (`url`).
    const res = await fetch(place.source || place.url, {
      headers: { 'User-Agent': USER_AGENT, 'Accept-Language': 'sv-SE,sv;q=0.9,en;q=0.5' },
      signal: AbortSignal.timeout(25000),
    });
    if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status });
    return res.text();
  }, { label: place.id });
}

// ---------- menu pictures ----------
// Some places only publish their menu as a picture. We save a copy on our own site
// (so visitors' browsers never contact the restaurant) and show it as a small preview
// that opens full size, with a link back to the original. Only real photo formats are
// accepted (no SVG), and the copy is only rewritten when the picture actually changes.

const IMG_DIR = path.join(ROOT, 'data', 'menu-images');
const IMG_TYPES = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
const IMG_MAX_BYTES = 3 * 1024 * 1024;

async function readMenuImage(cfg, prev, now) {
  const keep = (prev && prev.image) || null;
  if (FIXTURES) return keep;
  try {
    const res = await withRetries(async () => {
      const r = await fetch(cfg.menuImage, { headers: { 'User-Agent': USER_AGENT }, signal: AbortSignal.timeout(25000) });
      if (!r.ok) throw Object.assign(new Error(`HTTP ${r.status}`), { status: r.status });
      return r;
    }, { label: `${cfg.id} picture` });
    const type = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    const ext = IMG_TYPES[type];
    if (!ext) throw new Error(`not a photo (${type || 'no type'})`);
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > IMG_MAX_BYTES) throw new Error(`picture too large (${buf.length} bytes)`);
    const file = `${cfg.id}.${ext}`;
    const full = path.join(IMG_DIR, file);
    const old = existsSync(full) ? await readFile(full) : null;
    const changed = !old || !old.equals(buf);
    if (changed) {
      await mkdir(IMG_DIR, { recursive: true });
      await writeFile(full, buf);
    }
    // When the restaurant's server says the picture was last changed, if it says
    const lm = res.headers.get('last-modified');
    const updated = lm && !isNaN(Date.parse(lm)) ? new Date(lm).toISOString().slice(0, 10) : null;
    const image = { src: `data/menu-images/${file}`, from: cfg.menuImage, savedAt: changed || !keep ? now : keep.savedAt };
    if (updated) image.updated = updated;
    console.log(`${cfg.id}: menu picture ${changed ? 'saved' : 'unchanged'}${updated ? ` (theirs from ${updated})` : ''}`);
    return image;
  } catch (err) {
    console.warn(`${cfg.id}: menu picture not read (${err.message})${keep ? '; keeping the last copy' : ''}`);
    return keep;
  }
}

// ---------- main ----------

async function main() {
  const today = stockholmToday();
  const config = JSON.parse(await readFile(path.join(ROOT, 'places.json'), 'utf8'));
  const previous = existsSync(OUT) ? JSON.parse(await readFile(OUT, 'utf8')) : { places: [] };
  const prevById = Object.fromEntries((previous.places || []).map((p) => [p.id, p]));
  const now = new Date().toISOString();
  let failures = 0;

  // A last menu worth keeping: has dishes, is from today or the past week, not from the future.
  // What the calendar says about today (red day, eve, Christmas stretch), for the watchdog and the cards
  const holiday = holidayOn(today);
  const markHoliday = (p) => { delete p.holiday; if (holiday) p.holiday = { date: today, ...holiday }; return p; };
  const recent = (p) => !!(p && p.items && p.items.length && p.menuDate && p.menuDate <= today && daysBetween(p.menuDate, today) <= 7);
  const places = [];
  for (const cfg of config.places) {
    const base = { id: cfg.id, name: cfg.name, url: cfg.url, lat: cfg.lat ?? null, lon: cfg.lon ?? null };
    // Lunch price and what comes with it, as the place states it (hand-entered in places.json)
    if (cfg.price) base.price = cfg.price;
    if (cfg.includes) base.includes = cfg.includes;
    const prev = prevById[cfg.id];
    if (cfg.menuImage) {
      const image = await readMenuImage(cfg, prev, now);
      if (image) base.image = image;
    }
    if (cfg.kind === 'fixed') {
      places.push({ ...base, kind: 'fixed', veg: !!cfg.veg, note: cfg.note || '' });
      continue;
    }
    let lastHtml = '';
    // When the reader fails on a page that loaded, ask the AI fallback. Returns true when it
    // found today's menu (and added the place), false otherwise.
    const tryAi = async (html, reason) => {
      if (!AI_ON || !html) return false;
      try {
        const { items: aiItems } = await aiRead({ name: cfg.name, pageText: htmlToLines(html).join('\n'), today });
        const same = prev && prev.menuDate === today && JSON.stringify(prev.items) === JSON.stringify(aiItems);
        places.push({ ...base, kind: 'daily', menuDate: today, readAt: same ? prev.readAt : now, items: aiItems, note: cfg.note || '', readBy: 'ai', autoRead: `${today}: ${reason}`.slice(0, 200) });
        console.log(`${cfg.id}: AI fallback read ${aiItems.length} dishes for ${today} (reader: ${reason})`);
        return true;
      } catch (e) {
        console.warn(`${cfg.id}: AI fallback found nothing (${e.message})`);
        return false;
      }
    };
    try {
      // Fetch and read together, so a page that comes back without its menu gets one more try.
      const { menuDate, items, note: readNote, closed: readClosed } = await readAgainIfOdd(async () => {
        const html = await getPage(cfg);
        lastHtml = html;
        try {
          return readers[cfg.reader](html, today);
        } catch (err) {
          throw Object.assign(err, { unexpectedPage: true, pageText: html });
        }
      }, { label: cfg.id, wait: FIXTURES ? 0 : undefined });
      // Closed notices are never dishes: "STÄNGT - GOD JUL" on every line means closed today,
      // and the weekly dishes go with it. A stray "--" or "STÄNGT!" is just dropped.
      const split = splitNotices(items.filter((i) => i.text), today);
      const closed = readClosed || (menuDate === today ? split.closed : null);
      if (closed) {
        const same = prev && prev.closed && prev.menuDate === today && prev.closed.note === closed.note;
        const since = prev && prev.closed ? prev.closed.since || today : today;
        const c = { note: closed.note, since };
        if (closed.until) c.until = closed.until;
        places.push({ ...base, kind: 'daily', menuDate: today, readAt: same ? prev.readAt : now, items: [], note: cfg.note || '', closed: c });
        console.log(`${cfg.id}: closed today, their page says "${closed.note}"${closed.until ? ` (back ${closed.until})` : ''}`);
        continue;
      }
      const cleanItems = split.items.map((i) => (i.diet ? { text: i.text, diet: i.diet } : { text: i.text }));
      // Only a real menu replaces what we have. If the site shows nothing for today
      // (not posted yet, or a redesign broke the reader), keep the last menu we had;
      // the page labels it with its own date ("From Thursday · may have changed").
      // Menus older than a week are dropped rather than shown.
      // A menu dated after today is next week's, posted early (Bistrot on Friday afternoons,
      // 20 Nov 2026): never store it as today's. A kept menu from the future is ignored too,
      // so it can't block today's real menu (it did on Monday 23 Nov).
      const prevDate = prev && prev.menuDate && prev.menuDate <= today ? prev.menuDate : '';
      if (!cleanItems.length || !menuDate || menuDate > today || menuDate < prevDate || daysBetween(menuDate, today) > 7) {
        // Already read by the AI earlier today: keep that rather than asking again each run.
        if (prev && prev.readBy === 'ai' && prev.menuDate === today) { places.push({ ...prev, ...base }); console.log(`${cfg.id}: keeping today's AI-read menu`); continue; }
        if (await tryAi(lastHtml, 'page read, but no menu for today')) continue;
        const keep = recent(prev);
        places.push(keep ? { ...prev, ...base, note: prev.note || cfg.note || '' } : { ...base, kind: 'daily', menuDate: null, readAt: null, items: [], note: cfg.note || '' });
        console.log(`${cfg.id}: nothing new for ${today}; ${keep ? `keeping the menu from ${prev.menuDate}` : 'no recent menu to keep'}`);
        places[places.length - 1].problem = `${today}: page read, but no menu for today`;
        markHoliday(places[places.length - 1]);
        continue;
      }
      const same = prev && prev.menuDate === menuDate && JSON.stringify(prev.items) === JSON.stringify(cleanItems);
      places.push({
        ...base,
        kind: 'daily',
        menuDate: cleanItems.length ? menuDate : null,
        readAt: same ? prev.readAt : now,
        items: cleanItems,
        note: readNote || cfg.note || '',
      });
      if (menuDate !== today) markHoliday(places[places.length - 1]);
      console.log(`${cfg.id}: ${cleanItems.length} dishes for ${menuDate || 'no date'}${same ? ' (unchanged)' : ''}`);
    } catch (err) {
      // The reader's landmark is missing, but the page itself says they're closed for a holiday
      // ("Christmas closed - We'll see you in January"): that's a closed day, not a broken reader.
      const notice = err.unexpectedPage && err.pageText ? findHolidayNotice(htmlToLines(err.pageText), today) : null;
      if (notice) {
        const same = prev && prev.closed && prev.menuDate === today && prev.closed.note === notice.note;
        const c = { note: notice.note, since: prev && prev.closed ? prev.closed.since || today : today };
        if (notice.until) c.until = notice.until;
        places.push({ ...base, kind: 'daily', menuDate: today, readAt: same ? prev.readAt : now, items: [], note: cfg.note || '', closed: c });
        console.log(`${cfg.id}: reader found no menu (${err.message}), but their page says "${notice.note}": closed today`);
        continue;
      }
      if (err.unexpectedPage && prev && prev.readBy === 'ai' && prev.menuDate === today) { places.push({ ...prev, ...base }); console.log(`${cfg.id}: reader still fails (${err.message}); keeping today's AI-read menu`); continue; }
      if (err.unexpectedPage && await tryAi(err.pageText, err.message)) continue;
      failures++;
      const keep = recent(prev);
      console.warn(`${cfg.id}: could not read (${err.message}); ${keep ? 'keeping the last menu we had' : 'no recent menu to keep'}`);
      if (err.unexpectedPage) console.warn(`${cfg.id}: what the site sent on the last try: ${describePage(err.pageText)}`);
      places.push(keep ? { ...prev, ...base, note: prev.note || cfg.note || '' } : { ...base, kind: 'daily', menuDate: null, readAt: null, items: [], note: cfg.note || '' });
      // Kept in the data file so a failing reader can be spotted without the run logs.
      places[places.length - 1].problem = `${today}: ${err.message}`.slice(0, 200);
      markHoliday(places[places.length - 1]);
    }
  }

  // `day`: a red day or the Christmas stretch, so the page can mark fixed-menu cards on red days.
  const output = { about: 'Written by scripts/read-menus.mjs. Menus come from each restaurant’s own website.', ...(holiday ? { day: { date: today, ...holiday } } : {}), places };
  const text = JSON.stringify(output, null, 2) + '\n';
  const before = existsSync(OUT) ? await readFile(OUT, 'utf8') : '';
  if (text !== before) {
    await mkdir(path.dirname(OUT), { recursive: true });
    await writeFile(OUT, text);
    console.log('menus.json updated');
  } else {
    console.log('menus.json unchanged');
  }
  if (failures === config.places.filter((p) => p.kind !== 'fixed').length) {
    console.error('Every reader failed. Something is wrong beyond one site.');
    process.exitCode = 1;
  }
}

main();
