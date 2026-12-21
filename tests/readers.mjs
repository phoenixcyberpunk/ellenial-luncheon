// node tests/readers.mjs — reads saved copies of the restaurants' pages and checks the menus.
// Each folder in tests/fixtures/ holds <place id>.html files and expect.json:
//   [{ "today": "2026-12-15", "place": "kooperativet", "count": 9,
//      "has": ["Schnitzel"], "hasNot": ["Since 2002"], "veg": 1 }]
// Closed days: { "closed": true, "note": "Julledigt", "until": "2027-01-11" }; no menu on a
// holiday and no notice: { "holiday": true }.
// When a site changes, save its page in a new folder (curl -sL URL -o tests/fixtures/<name>/<id>.html)
// and add what today's menu should say. Old folders stay, so old layouts keep working too.
import { readdir, readFile, mkdtemp, rm } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FIX = path.join(ROOT, 'tests', 'fixtures');
let failed = 0;
const check = (name, ok, extra = '') => { if (!ok) failed++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `  ${extra}`}`); };

const tmp = await mkdtemp(path.join(tmpdir(), 'lunch-readers-'));
for (const dir of (await readdir(FIX)).sort()) {
  let cases;
  try { cases = JSON.parse(await readFile(path.join(FIX, dir, 'expect.json'), 'utf8')); } catch { continue; }
  for (const c of cases) {
    const out = path.join(tmp, `${dir}-${c.today}.json`);
    execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'read-menus.mjs')], {
      env: { ...process.env, LUNCHEON_FIXTURES: path.join(FIX, dir), LUNCHEON_TODAY: c.today, LUNCHEON_OUT: out, LUNCHEON_NO_AI: '1' },
      stdio: 'ignore',
    });
    const place = JSON.parse(await readFile(out, 'utf8')).places.find((p) => p.id === c.place) || {};
    const items = place.items || [];
    const all = items.map((i) => i.text).join('\n');
    const name = `${dir}: ${c.place} on ${c.today}`;
    if (c.closed != null) {
      // A closed day: their notice quoted, no dishes, and the reopening date if they gave one.
      check(`${name} is closed`, !!place.closed && place.menuDate === c.today && items.length === 0, JSON.stringify(place.closed));
      if (c.note) check(`${name} quotes "${c.note}"`, !!place.closed && place.closed.note.includes(c.note), place.closed && place.closed.note);
      if (c.until !== undefined) check(`${name} back ${c.until}`, ((place.closed || {}).until || null) === c.until, (place.closed || {}).until);
      continue;
    }
    if (c.holiday != null) {
      check(`${name} is probably closed for the holidays`, !place.closed && !!place.holiday && place.holiday.date === c.today && place.menuDate !== c.today, JSON.stringify(place));
      continue;
    }
    if (c.never) { for (const w of c.never) check(`${name} never shows "${w}" as a dish`, !all.includes(w)); }
    check(`${name} is today's menu`, place.menuDate === c.today && !place.problem, `${place.menuDate} ${place.problem || ''}`);
    if (c.count != null) check(`${name} has ${c.count} dishes`, items.length === c.count, `got ${items.length}`);
    for (const w of c.has || []) check(`${name} mentions "${w}"`, all.includes(w));
    for (const w of c.hasNot || []) check(`${name} leaves out "${w}"`, !all.includes(w));
    if (c.veg != null) check(`${name} has ${c.veg} veg dish(es)`, items.filter((i) => i.diet).length === c.veg, `got ${items.filter((i) => i.diet).length}`);
  }
}
await rm(tmp, { recursive: true, force: true });
console.log(failed ? `\n${failed} failed` : '\nAll passed');
process.exit(failed ? 1 : 0);
