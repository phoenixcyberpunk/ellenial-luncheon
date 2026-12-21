// Ellenial Lunch — watchdog. Runs right after the menu reader (same workflow).
//
// Tells Ellen by email when a lunch place's site seems to have changed, by opening a
// GitHub issue as the github-actions bot (GitHub emails the repo owner about it; issues
// opened with her own key would not notify her). One issue per place, never repeated:
// a repeat adds a comment, and the issue closes itself once the place reads fine again.
//
// Two signals, for places with a daily menu:
// - "Read fails twice": the reader couldn't read the site (e.g. HTTP 404, layout not
//   found) in this run and in the run before. Retries inside a run already cover blips.
// - "No menu by 11:00": on a weekday from 11:00 Stockholm time, the place still has no
//   menu for today. Either they're late or the site changed so the reader can't see it.
//
// Two quiet states, never alerts (Christmas 2026):
// - "closed": their page says so ("Julledigt vi ses igen I Januari"). Alerts again only if
//   the page still says closed after the date they gave, or for more than three weeks.
// - "holiday": no menu on a red day or in the Christmas stretch (Monday of Christmas week
//   to Trettondagen), and no notice. Probably closed. Normal rules apply again the next
//   ordinary weekday, so a real redesign is never hidden for long.
// Both close an open alert with a comment, since nothing is wrong.
//
// It compares data/menus.json from the last commit (the run before) with the file the
// reader just wrote. Usage in the workflow: node scripts/watchdog.mjs <previous.json>
// WATCHDOG_DRY=1 only prints what it would do. WATCHDOG_TEST=1 opens and closes one test
// issue, to check that the emails arrive.

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TITLE_PREFIX = 'Lunch alert: ';
// Not an alert: the AI fallback stepped in. Opened once, closes itself when the normal reader works again.
const AUTO_PREFIX = 'Lunch read automatically: ';
const LATE_FROM = '11:00';
// Mentioning the owner makes GitHub email her even if she doesn't watch the repo
// (mentions count as "participating"; a new issue alone only reaches watchers).
const CC = process.env.GITHUB_REPOSITORY_OWNER ? `\n\ncc @${process.env.GITHUB_REPOSITORY_OWNER}` : '';

export function stockholmNow(now = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Stockholm', weekday: 'short', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(now).map((x) => [x.type, x.value]));
  return {
    date: `${p.year}-${p.month}-${p.day}`,
    time: `${p.hour}:${p.minute}`,
    weekday: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(p.weekday) + 1,
  };
}

// A reader error from today ("2026-11-23: HTTP 404"), as opposed to "no menu for today yet".
function hardError(place, date) {
  const p = place && place.problem;
  if (!p || !p.startsWith(`${date}: `)) return null;
  const msg = p.slice(date.length + 2);
  return /page read, but no menu for today/.test(msg) ? null : msg;
}

// What each daily place needs: { id, name, state: 'ok' | 'alert', reason }
export function assess(prevData, nowData, now) {
  const { date, time, weekday } = now;
  const prevById = Object.fromEntries((prevData.places || []).map((p) => [p.id, p]));
  const out = [];
  for (const place of nowData.places || []) {
    if (place.kind !== 'daily') continue;
    const err = hardError(place, date);
    const prevErr = hardError(prevById[place.id], date);
    // hasToday: the card shows today's menu (perhaps kept from an earlier run today).
    // fresh: today's menu AND the last read worked, the only state that closes an issue.
    // Today's menu with one failed read is "wait and see" (30 Nov: a late 17:43 run got
    // one HTTP 500 from Masala and wrongly alerted "No menu for today").
    const hasToday = place.menuDate === date;
    const base = { id: place.id, name: place.name, url: place.url };
    if (place.closed && hasToday) {
      const c = place.closed;
      const weeks = c.since ? Math.round((Date.parse(date) - Date.parse(c.since)) / 86400000) : 0;
      if (c.until && date > c.until) {
        out.push({ ...base, state: 'alert', reason: `Their page still says closed ("${c.note}"), but they said they'd be back ${c.until}. They may have forgotten to update it, or the reader needs a look.` });
      } else if (!c.until && weeks > 21) {
        out.push({ ...base, state: 'alert', reason: `Their page has said closed ("${c.note}") since ${c.since}. They may have closed for good.` });
      } else {
        out.push({ ...base, state: 'closed', reason: `Their page says closed: "${c.note}"${c.until ? `, back ${c.until}` : ''}.` });
      }
      continue;
    }
    if (!hasToday && place.holiday && place.holiday.date === date) {
      const h = place.holiday;
      out.push({ ...base, state: 'holiday', reason: `No menu on ${h.name || 'a day in the Christmas holidays'}, and no notice on their page. Probably closed; normal checks resume on the next ordinary weekday.` });
      continue;
    }
    const fresh = hasToday && !place.problem;
    if (err && prevErr) {
      out.push({ id: place.id, name: place.name, url: place.url, state: 'alert', reason: `The reader couldn't read their site twice in a row today: ${err}. Their site has probably changed.` });
    } else if (!hasToday && weekday <= 5 && time >= LATE_FROM) {
      const why = err ? `the last read failed (${err})` : 'their page loads, but the reader finds no menu for today';
      out.push({ id: place.id, name: place.name, url: place.url, state: 'alert', reason: `No menu for today at ${time}: ${why}. They may be late or closed, or their site has changed.` });
    } else if (fresh && place.readBy === 'ai') {
      const why = String(place.autoRead || '').replace(/^\d{4}-\d{2}-\d{2}: /, '');
      out.push({ id: place.id, name: place.name, url: place.url, state: 'auto', reason: why });
    } else if (fresh) {
      out.push({ id: place.id, name: place.name, url: place.url, state: 'ok' });
    }
    // Otherwise (a first failure, or no menu yet before 11:00): wait and see.
  }
  return out;
}

async function gh(pathPart, init = {}) {
  const res = await fetch(`https://api.github.com/repos/${process.env.GITHUB_REPOSITORY}${pathPart}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${process.env.GITHUB_TOKEN}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'ellenial-lunch-watchdog',
      ...(init.body ? { 'Content-Type': 'application/json' } : {}),
    },
  });
  if (!res.ok) throw new Error(`GitHub ${init.method || 'GET'} ${pathPart}: HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
  return res.status === 204 ? null : res.json();
}

const runLink = () => (process.env.GITHUB_RUN_ID
  ? `${process.env.GITHUB_SERVER_URL}/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}`
  : 'local run');

async function main() {
  const dry = !!process.env.WATCHDOG_DRY;
  const now = stockholmNow();

  if (process.env.WATCHDOG_TEST) {
    const issue = await gh('/issues', { method: 'POST', body: JSON.stringify({
      title: `${TITLE_PREFIX}test (nothing is wrong)`,
      body: `This is a test of the Lunch watchdog, started by hand at ${now.time}. If you got this as an email, alerts reach you. It closes itself right away.\n\nRun: ${runLink()}${CC}`,
    }) });
    await gh(`/issues/${issue.number}`, { method: 'PATCH', body: JSON.stringify({ state: 'closed' }) });
    console.log(`Test issue #${issue.number} opened and closed.`);
    return;
  }

  const prevFile = process.argv[2];
  const prev = prevFile ? JSON.parse(await readFile(prevFile, 'utf8').catch(() => '{"places":[]}')) : { places: [] };
  const cur = JSON.parse(await readFile(path.join(ROOT, 'data', 'menus.json'), 'utf8'));
  const verdicts = assess(prev, cur, now);

  const open = dry ? [] : await gh('/issues?state=open&per_page=100');
  const openByTitle = Object.fromEntries(open.filter((i) => !i.pull_request && (i.title.startsWith(TITLE_PREFIX) || i.title.startsWith(AUTO_PREFIX))).map((i) => [i.title, i]));

  const close = async (issue, why) => {
    if (dry) { console.log(`[dry] close "${issue.title}"`); return; }
    await gh(`/issues/${issue.number}/comments`, { method: 'POST', body: JSON.stringify({ body: why }) });
    await gh(`/issues/${issue.number}`, { method: 'PATCH', body: JSON.stringify({ state: 'closed' }) });
    console.log(`Closed #${issue.number}: ${issue.title}`);
  };
  for (const v of verdicts) {
    const title = `${TITLE_PREFIX}${v.name}`;
    const existing = openByTitle[title];
    const autoTitle = `${AUTO_PREFIX}${v.name}`;
    const autoIssue = openByTitle[autoTitle];
    if (v.state === 'auto') {
      if (existing) await close(existing, `${v.name} has today's menu again (${now.date} ${now.time}), read by the AI fallback. Closing; a separate note says so.`);
      if (!autoIssue) {
        const body = `Nothing to do. ${v.name}'s normal reader failed (${v.reason}), so today's menu was read by the AI fallback instead. Every dish on the card was checked word for word against their page, and the card says "read automatically".

Their site: ${v.url}
Run: ${runLink()}

If this stays open for days, their site has changed for good and the reader can be updated in a later Claude session. It closes itself when the normal reader works again.${CC}`;
        if (dry) { console.log(`[dry] open "${autoTitle}"`); continue; }
        const issue = await gh('/issues', { method: 'POST', body: JSON.stringify({ title: autoTitle, body }) });
        console.log(`Opened #${issue.number}: ${autoTitle}`);
      }
      continue;
    }
    if (v.state === 'closed' || v.state === 'holiday') {
      if (existing) await close(existing, `Nothing wrong: ${v.reason} Closing (${now.date} ${now.time}).`);
      if (autoIssue) await close(autoIssue, `${v.name} is closed today, so there's nothing to read. Closing.`);
      continue;
    }
    if (v.state === 'ok' && autoIssue) await close(autoIssue, `The normal reader works again: ${v.name} has today's menu (${now.date} ${now.time}). Closing.`);
    if (v.state === 'alert') {
      const body = `${v.reason}\n\nTheir site: ${v.url}\nChecked ${now.date} at ${now.time} (Stockholm). Run: ${runLink()}\n\nThe card keeps showing the last menu the reader had, with its date. This issue closes itself when the place reads fine again.${CC}`;
      if (dry) { console.log(`[dry] ${existing ? 'comment on' : 'open'} "${title}": ${v.reason}`); continue; }
      if (!existing) {
        const issue = await gh('/issues', { method: 'POST', body: JSON.stringify({ title, body }) });
        console.log(`Opened #${issue.number}: ${title}`);
      } else if (!existing.body.includes(now.date) && !(await lastCommentHas(existing.number, now.date))) {
        await gh(`/issues/${existing.number}/comments`, { method: 'POST', body: JSON.stringify({ body: `Still happening.\n\n${body}` }) });
        console.log(`Commented on #${existing.number}: ${title}`);
      } else {
        console.log(`Already reported today: ${title}`);
      }
    } else if (existing) {
      await close(existing, `Reading works again: ${v.name} has today's menu (${now.date} ${now.time}). Closing.`);
    }
  }
  const n = (st) => verdicts.filter((v) => v.state === st).length;
  console.log(`Watchdog: ${n('alert')} alert(s), ${n('ok')} fine, ${n('auto')} read automatically, ${n('closed')} closed, ${n('holiday')} probably closed for a holiday.`);
}

// Only one comment per issue per day, so a broken site gives one email a day, not one per run.
async function lastCommentHas(number, date) {
  const comments = await gh(`/issues/${number}/comments?per_page=100`);
  const last = comments[comments.length - 1];
  return !!(last && last.body.includes(date));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => { console.error(`Watchdog failed: ${err.message}`); process.exitCode = 1; });
}
