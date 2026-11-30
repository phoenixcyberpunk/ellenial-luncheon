// A site that doesn't answer once (a network blip, a slow server, a busy moment) gets
// two more tries, a little apart, before we give up on it for this run. Only real
// "try again" errors are retried: no connection, timeouts, 429 and 5xx. A 404 or 403
// means the page itself is wrong, so trying again would only waste time.
export const RETRY_WAITS_MS = (process.env.READ_MENUS_RETRY_WAITS ?? '5000,20000')
  .split(',').filter(Boolean).map(Number);

export function isRetryable(err) {
  const status = err?.status;
  if (status) return status === 429 || status >= 500;
  return true; // fetch failed, DNS, reset, timeout
}

export async function withRetries(task, { waits = RETRY_WAITS_MS, label = '', sleep } = {}) {
  const pause = sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  for (let attempt = 0; ; attempt++) {
    try {
      return await task();
    } catch (err) {
      if (attempt >= waits.length || !isRetryable(err)) throw err;
      console.warn(`${label}: ${err.message}; trying again in ${waits[attempt] / 1000} s`);
      await pause(waits[attempt]);
    }
  }
}

// A site can also answer normally (HTTP 200) but send a page without its menu: a bot
// check, a busy-server page, a half-built page. On 30 Nov 2026 at 08:20 three unrelated
// sites (Bistrot, Kooperativet, Masala) did that in the same run and were fine again an
// hour later. So when a reader can't find its landmark on the page, we wait a little and
// read the page once more. Only errors marked `unexpectedPage` are read again: network
// errors and HTTP errors have already had their tries in withRetries.
export const READ_AGAIN_WAIT_MS = Number(process.env.READ_MENUS_READ_AGAIN_MS ?? 20000);

export async function readAgainIfOdd(read, { wait = READ_AGAIN_WAIT_MS, label = '', sleep } = {}) {
  const pause = sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  try {
    return await read();
  } catch (err) {
    if (!err?.unexpectedPage) throw err;
    console.warn(`${label}: the page came back without its menu (${err.message}). It sent: ${describePage(err.pageText)}. Reading it again in ${wait / 1000} s`);
    await pause(wait);
    return read();
  }
}

// A short, log-friendly description of a page, so a failed read shows what the site sent
// (a block page, a maintenance page, or a real redesign).
export function describePage(html) {
  if (typeof html !== 'string') return 'nothing';
  const title = (html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || '').replace(/\s+/g, ' ').trim();
  const text = html
    .replace(/<(script|style|noscript|svg|template|head)[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;|&#160;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const kb = Math.round(Buffer.byteLength(html) / 1024);
  return `${kb} kB, title "${title.slice(0, 80) || 'none'}", text starts "${text.slice(0, 160)}"`;
}
