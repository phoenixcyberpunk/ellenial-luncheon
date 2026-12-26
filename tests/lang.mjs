// Every text in Lunch has a Swedish version in sv.js, and {placeholders} match in both languages.
// Covers the app's own texts and the places' notes in places.json. Run: node tests/lang.mjs
import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';

const read = (file) => readFile(new URL('../' + file, import.meta.url), 'utf8');
const window = {};
new Function('window', await read('sv.js'))(window);
const SV = window.ELLENIAL_SV;

const wanted = [];
// tx('…') and tx(test ? '…' : '…')
for (const call of (await read('app.js')).matchAll(/\btx\(([^{}]*?)(?:, \{|\))/g)) {
  for (const text of call[1].matchAll(/'((?:[^'\\]|\\.)*)'/g)) wanted.push(text[1]);
}
for (const place of JSON.parse(await read('places.json')).places) {
  if (place.note) wanted.push(place.note);
  if (place.includes) wanted.push(place.includes);
}
wanted.push(JSON.parse(await read('data/masala-menus.json')).always);

assert.deepEqual([...new Set(wanted)].filter((text) => !Object.hasOwn(SV, text)), [], 'missing in sv.js');

const names = (text) => (text.match(/\{\w+\}/g) || []).sort().join();
for (const [en, sv] of Object.entries(SV)) assert.equal(names(sv), names(en), en);
console.log(`ok: ${Object.keys(SV).length} Swedish texts, none missing`);
