// Ellenial Lunch — main screen.
// Reads data/menus.json (written every weekday morning by scripts/read-menus.mjs)
// and shows every place's menu for today on one screen. No cookies, no tracking.
(function () {
  'use strict';

  window.EllenialLang.page(); // the words in index.html, in the chosen language
  var tx = window.tx;         // every text goes through tx(); the Swedish is in sv.js
  var LOCALE = window.EllenialLang.lang === 'sv' ? 'sv-SE' : 'en-GB'; // for dates

  var TZ = 'Europe/Stockholm';
  // Walking times are counted from Lindholmen Science Park (Lindholmspiren 3–5).
  var ORIGIN = { lat: 57.7066, lon: 11.9405 };
  var WALK_M_PER_MIN = 80;   // a relaxed lunch pace
  var DETOUR = 1.3;          // streets are not straight lines

  var state = { here: null, data: null, filters: { veg: false, near: false, nopork: false }, open: {}, hearts: [], sortHearts: [] };
  var HEARTS_KEY = 'luncheon.shortlist';
  var FOLD_AFTER = 4; // dishes shown before "Show all"

  function stockholmDate(d) {
    // YYYY-MM-DD in Stockholm time
    return new Intl.DateTimeFormat('sv-SE', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
  }
  function stockholmTime(d) {
    return new Intl.DateTimeFormat('sv-SE', { timeZone: TZ, hour: '2-digit', minute: '2-digit' }).format(d);
  }
  function weekdayName(d) {
    return new Intl.DateTimeFormat(LOCALE, { timeZone: TZ, weekday: 'long' }).format(d);
  }
  function weekdayIndex(d) {
    var s = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, weekday: 'short' }).format(d);
    return ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(s);
  }

  // ISO week number (Swedish weeks: Monday first) of a YYYY-MM-DD date
  function isoWeek(ymd) {
    var d = new Date(ymd + 'T12:00:00Z');
    var day = d.getUTCDay() || 7;
    d.setUTCDate(d.getUTCDate() + 4 - day);
    var yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
    return Math.ceil(((d - yearStart) / 86400000 + 1) / 7);
  }
  function addDays(ymd, n) {
    var d = new Date(ymd + 'T12:00:00Z');
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
  }
  // Monday of the week a date is in
  function weekStart(ymd) {
    var day = new Date(ymd + 'T12:00:00Z').getUTCDay() || 7;
    return addDays(ymd, 1 - day);
  }

  // Straight-line metres between two points
  function metresBetween(a, b) {
    var R = 6371000, toRad = Math.PI / 180;
    var dLat = (b.lat - a.lat) * toRad, dLon = (b.lon - a.lon) * toRad;
    var h = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(a.lat * toRad) * Math.cos(b.lat * toRad) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
    return 2 * R * Math.asin(Math.sqrt(h));
  }
  // Walking minutes from Science Park, or from where you are while "Near me" is on
  function walkMinutes(p) {
    if (typeof p.lat !== 'number' || typeof p.lon !== 'number') return null;
    var metres = metresBetween(state.here || ORIGIN, p) * DETOUR;
    return Math.max(1, Math.round(metres / WALK_M_PER_MIN));
  }

  // What we can honestly say about one place today
  // Closed (their page says so), holiday (no menu on a red day or in the Christmas stretch)
  // and redday (a fixed menu on a red day) are quiet cards: no dishes, no price, just why.
  function classify(p, today) {
    var day = state.data && state.data.day;
    if (p.kind === 'fixed') return day && day.date === today && day.kind === 'red' ? 'redday' : 'fixed';
    if (p.closed && (p.menuDate === today || (p.closed.until && today < p.closed.until))) return 'closed';
    var hasItems = p.items && p.items.length > 0;
    if (hasItems && p.menuDate === today) return 'fresh';
    if (p.holiday && p.holiday.date === today) return 'holiday';
    if (hasItems) return 'stale';
    return 'missing';
  }

  // 🐷: a guess from the dish's words (pork.js). Veg and vegan dishes never get one.
  function dishIsVeg(it) {
    var m = it.text.trim().match(/^([^:]{2,22}):\s+/);
    var label = m ? m[1].trim() : '';
    return it.diet === 'veg' || it.diet === 'vegan' || /\bvegan/i.test(it.text) || VEG_LEAD.test(label);
  }
  function dishIsPork(it) {
    return !!(window.EllenialPork && window.EllenialPork.looksLikePork(it.text, dishIsVeg(it)));
  }
  // With "No pork" on, a place whose every dish looks like pork has nothing left to show.
  function onlyPork(p) {
    if (p.kind === 'fixed' || p.state === 'fixed' || !p.items || !p.items.length) return false;
    return p.items.every(dishIsPork);
  }

  var QUIET = { closed: true, holiday: true, redday: true };

  // "Back Monday 11 January."
  function backOn(iso) {
    var d = new Date(iso + 'T12:00:00Z');
    return tx('Back {date}.', { date: d.toLocaleDateString(LOCALE, { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'Europe/Stockholm' }).replace(',', '') });
  }

  var VEG_LEAD = /^(vegan(sk[at]?)?|vegetari(sk[at]?|an|ska)|veggie|veg|plant[\s-]?based|växtbaserad[et]?)\b[\s:·–-]*/i;

  function hasVeg(p) {
    if (p.kind === 'fixed') return !!p.veg;
    return (p.items || []).some(function (i) { return i.diet === 'veg' || i.diet === 'vegan'; });
  }

  // ---------- Lunch planner, step 1: hearts on this phone ----------
  // Your shortlist for today, kept in this browser only (localStorage) and forgotten at
  // midnight: it's saved together with today's date and ignored once the date has passed.
  // Nothing is sent anywhere. Storage can be missing or blocked, so every use is guarded.
  function loadHearts() {
    var today = stockholmDate(new Date());
    try {
      var saved = JSON.parse(window.localStorage.getItem(HEARTS_KEY) || 'null');
      if (saved && saved.date === today && Array.isArray(saved.ids)) return saved.ids.filter(function (id) { return typeof id === 'string'; });
    } catch (e) { /* storage unavailable: start empty */ }
    return [];
  }
  function saveHearts() {
    try {
      if (state.hearts.length) window.localStorage.setItem(HEARTS_KEY, JSON.stringify({ date: stockholmDate(new Date()), ids: state.hearts }));
      else window.localStorage.removeItem(HEARTS_KEY);
    } catch (e) { /* the shortlist still works until the page is closed */ }
  }
  function isHearted(id) { return state.hearts.indexOf(id) !== -1; }

  // Tapping a heart never moves cards: the list keeps its order while you're on the page.
  // A copy of the card goes into "Your hearts" at the top (feedback 11 Nov 2026), and the
  // page is held still while that strip grows or shrinks above you.
  function toggleHeart(p, fromNode) {
    var on = !isHearted(p.id);
    var hadFocus = fromNode && fromNode.contains(document.activeElement);
    var fromStrip = !!(fromNode && fromNode.id === 'fav-' + p.id);
    var stripIndex = fromStrip ? Array.prototype.indexOf.call(document.getElementById('hearts-list').children, fromNode) : -1;
    state.hearts = on ? state.hearts.concat(p.id) : state.hearts.filter(function (id) { return id !== p.id; });
    saveHearts();
    keepStill(fromStrip ? null : fromNode, function () {
      var card = document.getElementById('place-' + p.id);
      if (card) updateHeart(card, p);
      renderHearts();
      // Pinning folds "Jump to a place" to make the page calmer (Ellen, 11 Nov); you can open it again
      var jumpBox = document.getElementById('jump-box');
      if (on && jumpBox) jumpBox.open = false;
    });
    if (on && !fromStrip) showPinned();
    // Unhearting from inside the strip removes that card, so focus moves on instead of getting lost
    if (fromStrip && hadFocus) {
      var left = document.getElementById('hearts-list').querySelectorAll('.card');
      var next = left[Math.min(stripIndex, left.length - 1)];
      var listCard = document.getElementById('place-' + p.id);
      var target = next ? next.querySelector('.heart') : (listCard ? listCard.querySelector('.heart') : null);
      if (target) target.focus({ preventScroll: !!next });
    }
    renderShortlist();
    queueSave();
    announce(tx(on ? '{place} pinned to Your hearts. Top takes you there.' : '{place} removed from Your hearts.', { place: p.name }));
  }

  // Hold whatever you're looking at in place while something above it changes height.
  // Most browsers do this by themselves (scroll anchoring); this covers the ones that don't.
  function keepStill(anchor, change) {
    if (!anchor || !document.body.contains(anchor)) anchor = firstCardOnScreen();
    var before = anchor ? anchor.getBoundingClientRect().top : null;
    change();
    if (!anchor || !document.body.contains(anchor)) return;
    function settle() {
      var moved = anchor.getBoundingClientRect().top - before;
      if (Math.abs(moved) >= 1) window.scrollBy({ left: 0, top: moved, behavior: 'instant' });
    }
    settle();
    // The browser's own scroll anchoring can still nudge the page on the next frame
    // (it does when "Jump to a place" folds at the same time), so check once more then
    window.requestAnimationFrame(function () { window.requestAnimationFrame(settle); });
  }
  function firstCardOnScreen() {
    var cards = document.querySelectorAll('#list .card');
    for (var i = 0; i < cards.length; i++) if (cards[i].getBoundingClientRect().bottom > 0) return cards[i];
    return null;
  }

  // After a heart: "Pinned to Your hearts · Top takes you there" in a bubble pointing at the
  // Top button (Ellen, 11 Nov), which shows while the bubble does. Fades after about 3 seconds.
  var pinnedTimers = [];
  function showPinned() {
    var bubble = document.getElementById('pinned');
    if (!bubble) return;
    pinnedTimers.forEach(window.clearTimeout);
    bubble.classList.remove('is-out');
    bubble.hidden = false;
    state.pinnedShowing = true;
    updateToTop();
    pinnedTimers = [
      window.setTimeout(function () { bubble.classList.add('is-out'); }, 3000),
      window.setTimeout(function () {
        bubble.hidden = true;
        bubble.classList.remove('is-out');
        state.pinnedShowing = false;
        updateToTop();
      }, 3500)
    ];
  }
  var updateToTop = function () {};

  // "Your hearts": full copies of your hearted places, in the order you hearted them.
  // The filters apply here too, so the strip never shows a dish the list below hides.
  function renderHearts() {
    var box = document.getElementById('hearts');
    var holder = document.getElementById('hearts-list');
    var allTitle = document.getElementById('all-title');
    if (!box || !holder) return;
    holder.textContent = '';
    var byId = {};
    (state.placesNow || []).forEach(function (p) { byId[p.id] = p; });
    var mine = state.hearts.map(function (id) { return byId[id]; }).filter(Boolean);
    var shown = mine.filter(matchesFilters);
    shown.forEach(function (p) {
      var node = card(p);
      node.id = 'fav-' + p.id;
      node.classList.add('is-fav');
      holder.appendChild(node);
    });
    var n = mine.length;
    box.hidden = n === 0;
    allTitle.hidden = n === 0;
    document.getElementById('hearts-count').textContent = String(n);
    var hidden = n - shown.length;
    document.getElementById('hearts-note').textContent = hidden
      ? (hidden === 1 ? tx('1 of them is hidden by your filters.') : tx('{n} of them are hidden by your filters.', { n: hidden }))
      : tx('Kept up here for today. They stay in the list below too.');
  }

  function matchesFilters(p) {
    if (state.filters.veg && !hasVeg(p)) return false;
    if (state.filters.near && (p.walk == null || p.walk > 10)) return false;
    if (state.filters.nopork && onlyPork(p)) return false;
    return true;
  }

  function updateHeart(node, p) {
    var heart = node.querySelector('.heart');
    var on = isHearted(p.id);
    heart.setAttribute('aria-pressed', String(on));
    var count = heart.querySelector('.heart__count');
    if (plan.lunch) {
      // In a lunch: the number is everyone's hearts; the name list says who
      var who = heartedBy(p.id);
      count.textContent = who.length ? String(who.length) : '';
      var list = who.length ? listNames(who) : tx('nobody yet');
      heart.setAttribute('aria-label', tx('{place}: hearted by {names}.', { place: p.name, names: list }) + ' ' + (on ? tx('Remove your heart') : tx('Add your heart')));
      heart.title = tx('Hearted by {names}', { names: list });
      node.classList.toggle('is-group-hearted', who.length > 0);
      updatePick(node, p, who.length);
    } else {
      updatePick(node, p, 0);
      count.textContent = '';
      heart.setAttribute('aria-label', tx(on ? '{place} is in Your hearts. Remove it' : 'Add {place} to Your hearts', { place: p.name }));
      heart.title = on ? tx('In Your hearts (tap to remove)') : tx('Add to Your hearts');
      node.classList.remove('is-group-hearted');
    }
    node.classList.toggle('is-hearted', on);
  }

  // On a card in a lunch: "✓ We're going here · picked by Anna" on the chosen place, and a button
  // on every hearted place to pick it (or undo the pick on the chosen one)
  function updatePick(node, p, hearts) {
    var label = node.querySelector('.picked');
    var row = node.querySelector('.pick-row');
    var btn = row.querySelector('.pick-btn');
    var gp = plan.lunch ? groupPick() : null;
    var chosen = !!(gp && gp.id === p.id);
    node.classList.toggle('is-picked', chosen);
    label.hidden = !chosen;
    label.textContent = chosen ? tx('✓ We’re going here · picked by {name}', { name: gp.by }) : '';
    var canPick = !!(plan.lunch && plan.loaded && myName() && (hearts > 0 || chosen));
    row.hidden = !canPick;
    if (!canPick) return;
    btn.className = chosen ? 'pick-btn btn-quiet' : (gp ? 'pick-btn btn-quiet' : 'pick-btn btn');
    btn.textContent = chosen ? tx('Undo pick') : gp ? tx('Go here instead') : tx('We’re going here');
    btn.setAttribute('aria-label', tx(chosen ? 'Undo the pick of {place}' : gp ? 'Go to {place} instead' : 'We’re going to {place}', { place: p.name }));
    btn.onclick = function () { setPick(chosen ? null : p.id); };
  }

  function announce(text) {
    var el = document.getElementById('announce');
    if (!el) return;
    el.textContent = '';
    window.setTimeout(function () { el.textContent = text; }, 50);
  }

  function renderShortlist() {
    var box = document.getElementById('shortlist');
    if (!box) return;
    var byId = {};
    ((state.data && state.data.places) || []).forEach(function (p) { byId[p.id] = p; });
    var inLunch = !!plan.lunch;
    // Places in the bar: yours alone, or in a lunch everyone's (most hearts first, then in the order hearted)
    var ids = inLunch ? groupPlaceIds() : state.hearts.slice();
    ids = ids.filter(function (id) { return byId[id]; });
    var n = ids.length;
    box.hidden = n === 0;
    document.body.classList.toggle('has-shortlist', n > 0);
    var noun = n === 1 ? tx('1 place') : tx('{n} places', { n: n });
    document.getElementById('shortlist-text').textContent = (inLunch ? tx('Hearted together') : tx('Your hearts')) + ' · ' + noun;
    // On your own, Clear sits with Your hearts; in a lunch the bar keeps "Clear mine"
    var names = document.getElementById('shortlist-names');
    names.textContent = '';
    ids.forEach(function (id) {
      var p = byId[id];
      if (names.childNodes.length) names.appendChild(document.createTextNode(', '));
      var a = document.createElement('a');
      a.href = '#place-' + id;
      a.textContent = p.name;
      a.addEventListener('click', function (e) { e.preventDefault(); goTo(id, !inLunch); });
      names.appendChild(a);
      if (inLunch) names.appendChild(document.createTextNode(' (' + listNames(heartedBy(id)) + ')'));
    });
    document.getElementById('ask-friends').hidden = inLunch;
    // With no hearts the bar is hidden, so "Plan lunch with friends" starts a lunch without hearting first
    var start = document.getElementById('plan-start');
    if (start) start.hidden = inLunch || n > 0 || !P();
    var clear = document.getElementById('shortlist-clear');
    clear.textContent = inLunch ? tx('Clear mine') : tx('Clear');
    clear.hidden = state.hearts.length === 0 || !inLunch;
    var stripClear = document.getElementById('hearts-clear');
    if (stripClear) stripClear.hidden = inLunch;
  }

  // ---------- Lunch planner, step 3: plan lunch together ----------
  // "Ask friends" makes a link. Everyone who opens it hearts places, and all of you see each
  // other's hearts as they happen. Names and hearts are scrambled on the phone before they're
  // sent (planner-store.js), and the server deletes the whole lunch at midnight.
  var NAME_KEY = 'luncheon.name';
  var LUNCH_KEY = 'luncheon.lunch';
  var plan = {
    lunch: null, loaded: false, answers: [], myId: null, rev: null,
    out: false, host: false, pick: null, pickAt: 0, lastPick: null, saving: false, again: false, conflictRetry: false, stop: null, reloadTimer: null
  };
  var P = function () { return window.LunchPlanner; };

  function store(key, value) {
    try {
      if (value == null) window.localStorage.removeItem(key);
      else window.localStorage.setItem(key, typeof value === 'string' ? value : JSON.stringify(value));
    } catch (e) { /* storage unavailable: works until the page is closed */ }
  }
  function stored(key) {
    try { return window.localStorage.getItem(key); } catch (e) { return null; }
  }
  function myName() { return (stored(NAME_KEY) || plan.name || '').trim(); }
  function setMyName(name) {
    name = String(name || '').replace(/\s+/g, ' ').trim().slice(0, 40);
    plan.name = name;
    store(NAME_KEY, name || null);
    return name;
  }

  // Other people's answers (yours comes from this phone, so it's always up to date)
  function others() {
    return plan.answers.filter(function (x) { return x.id !== plan.myId && x.data && x.data.name; });
  }
  // Who hearted a place: "you" first, then friends in the order they joined.
  // People who said they're not joining today don't count.
  function heartedBy(id) {
    var who = [];
    if (!plan.out && isHearted(id)) who.push(tx('you'));
    others().forEach(function (x) {
      if (!x.data.out && x.data.hearts.indexOf(id) !== -1) who.push(x.data.name);
    });
    return who;
  }
  // Places with hearts: most hearts first, ties by the order of this phone's list
  function groupPlaceIds() {
    var seen = [], count = {};
    function add(id) { if (seen.indexOf(id) === -1) seen.push(id); count[id] = (count[id] || 0) + 1; }
    if (!plan.out) state.hearts.forEach(add);
    others().forEach(function (x) { if (!x.data.out) x.data.hearts.forEach(add); });
    return seen.map(function (id, i) { return { id: id, n: count[id], i: i }; })
      .sort(function (a, b) { return b.n - a.n || a.i - b.i; })
      .map(function (x) { return x.id; });
  }
  function listNames(who) {
    if (!who.length) return '';
    var names = who.slice();
    if (names.length === 1) return names[0];
    return names.slice(0, -1).join(', ') + tx(' and ') + names[names.length - 1];
  }
  function hostName() {
    if (plan.host) return ''; // you: the banner has its own line for that
    var h = others().filter(function (x) { return x.data.host; })[0];
    return h ? h.data.name : '';
  }

  // "We're going here": the newest pick in the lunch wins, whoever made it. Undoing a pick is a
  // newer pick of nothing, so it clears the place for everyone.
  function groupPick() {
    var best = plan.pickAt ? { id: plan.pick, at: plan.pickAt, by: tx('you#by') } : null;
    others().forEach(function (x) {
      if (x.data.pickAt && (!best || x.data.pickAt > best.at)) best = { id: x.data.pick, at: x.data.pickAt, by: x.data.name };
    });
    if (!best || !best.id || !placeById(best.id)) return null;
    return best;
  }
  function newestPickAt() {
    var at = plan.pickAt || 0;
    others().forEach(function (x) { if (x.data.pickAt > at) at = x.data.pickAt; });
    return at;
  }
  function placeById(id) {
    return ((state.data && state.data.places) || []).filter(function (p) { return p.id === id; })[0] || null;
  }
  function setPick(id) {
    plan.pick = id;
    plan.pickAt = Math.max(Date.now(), newestPickAt() + 1); // newer than any pick seen, even if clocks differ
    plan.lastPick = id;
    queueSave();
    refreshLunch();
    var p = id && placeById(id);
    announce(p ? tx('Picked {place}. Everyone in the lunch sees it.', { place: p.name }) : tx('Pick undone.'));
  }

  function myData() {
    return { name: myName(), hearts: state.hearts.slice(0, 30), out: plan.out, pick: plan.pick, pickAt: plan.pickAt, host: plan.host };
  }

  // One save at a time; a change made while saving is sent right after.
  // If someone else wrote to your answer meanwhile (a second tab), read it again and retry once.
  function queueSave() {
    if (!plan.lunch || !plan.loaded || !myName() || !P()) return;
    if (plan.saving) { plan.again = true; return; }
    plan.saving = true;
    P().save(plan.lunch, plan.myId, myData(), plan.rev).then(function (rev) {
      plan.rev = rev;
      plan.conflictRetry = false;
    }, function (e) {
      if (e && e.code === 'edit_conflict' && !plan.conflictRetry) {
        plan.conflictRetry = true;
        plan.again = true;
        return reloadLunch();
      }
      planError(e);
    }).then(function () {
      plan.saving = false;
      if (plan.again) { plan.again = false; queueSave(); }
    });
  }

  function planError(e) {
    var code = e && e.code;
    if (code === 'lunch_ended' || code === 'lunch_not_found') { endLunch(); return; }
    var text = {
      lunch_full: tx('This lunch is full (30 people), so your hearts stay on this phone.'),
      offline: tx('Couldn’t reach the lunch just now. Your hearts are kept on this phone and sent when you’re back online.'),
      rate_limited: tx('Too many new lunches from here right now. Try again in a while.')
    }[code] || tx('Something went wrong with the lunch. Try again in a moment.');
    announce(text);
    var t = document.getElementById('lunch-text');
    if (t && plan.lunch) t.textContent = text;
  }

  // Read everyone's answers again. The first time, this phone's saved answer (if any) wins
  // over what's in this browser, so reopening the link on the same phone picks up where you were.
  function reloadLunch() {
    if (!plan.lunch || !P()) return Promise.resolve();
    var lunch = plan.lunch;
    return P().load(lunch).then(function (res) {
      if (plan.lunch !== lunch) return;
      plan.answers = res.answers;
      var mine = res.answers.filter(function (x) { return x.id === plan.myId; })[0];
      if (mine) {
        plan.rev = mine.revision;
        if (!plan.loaded) {
          state.hearts = mine.data.hearts.slice();
          saveHearts();
          plan.out = mine.data.out;
          plan.host = mine.data.host;
          plan.pick = mine.data.pick;
          plan.pickAt = mine.data.pickAt || 0;
          if (mine.data.name && !myName()) setMyName(mine.data.name);
        }
      } else if (!plan.loaded) {
        plan.rev = null;
      }
      var first = !plan.loaded;
      plan.loaded = true;
      var gp = groupPick();
      var gpId = gp ? gp.id : null;
      if (!first && gpId !== plan.lastPick) {
        var gpPlace = gp && placeById(gp.id);
        announce(gpPlace ? tx('{name} picked {place}.', { name: gp.by, place: gpPlace.name }) : tx('The pick was undone.'));
      }
      plan.lastPick = gpId;
      if (first && !mine && myName()) queueSave(); // join with the hearts you already had
      refreshLunch();
    }, planError);
  }

  // Update hearts, the bar and the banner in place. Cards never move while you're looking.
  function refreshLunch() {
    var byId = {};
    ((state.data && state.data.places) || []).forEach(function (p) { byId[p.id] = p; });
    document.querySelectorAll('.card').forEach(function (node) {
      var p = byId[node.id.replace(/^(place|fav)-/, '')];
      if (p) updateHeart(node, p);
    });
    // Your hearts can change here when reopening a lunch link brings back this phone's saved answer
    var stripIds = Array.prototype.map.call(document.querySelectorAll('#hearts-list .card'), function (n) { return n.id.replace(/^fav-/, ''); });
    var wanted = state.hearts.filter(function (id) {
      var p = (state.placesNow || []).filter(function (x) { return x.id === id; })[0];
      return p && matchesFilters(p);
    });
    if (stripIds.join() !== wanted.join()) keepStill(null, renderHearts);
    renderShortlist();
    renderLunchBanner();
  }

  function scheduleReload() {
    window.clearTimeout(plan.reloadTimer);
    plan.reloadTimer = window.setTimeout(reloadLunch, 300);
  }

  function joinLunch(lunch, opts) {
    plan.lunch = lunch;
    plan.loaded = false;
    plan.answers = [];
    plan.myId = P().myAnswerId(lunch.id);
    plan.rev = null;
    plan.out = false;
    plan.pick = null; plan.pickAt = 0; plan.lastPick = null;
    plan.host = !!(opts && opts.host);
    store(LUNCH_KEY, { id: lunch.id, secret: lunch.secret, day: lunch.day || stockholmDate(new Date()) });
    if (plan.stop) plan.stop();
    plan.stop = P().watch(lunch, scheduleReload);
    return reloadLunch();
  }

  function forgetLunch() {
    if (plan.stop) plan.stop();
    plan.stop = null;
    plan.lunch = null;
    plan.loaded = false;
    plan.answers = [];
    plan.host = false;
    plan.out = false;
    plan.pick = null; plan.pickAt = 0; plan.lastPick = null;
    store(LUNCH_KEY, null);
  }

  function endLunch() {
    forgetLunch();
    plan.ended = true;
    refreshLunch();
    announce(tx('This lunch has ended.'));
  }

  // On page open: a link in the address wins, else a lunch you're in today on this phone.
  // The secret is taken out of the address bar once read (it stays in this phone's storage).
  function startLunch() {
    if (!P()) return Promise.resolve();
    var fromLink = P().parseLink(window.location.hash);
    if (fromLink && window.history && window.history.replaceState) {
      window.history.replaceState(null, '', window.location.pathname + window.location.search);
    }
    var saved = null;
    try { saved = JSON.parse(stored(LUNCH_KEY) || 'null'); } catch (e) { saved = null; }
    if (saved && saved.day !== stockholmDate(new Date())) { store(LUNCH_KEY, null); saved = null; }
    var pick = fromLink || saved;
    if (!pick) return Promise.resolve();
    var sameAsSaved = saved && fromLink && saved.id === fromLink.id;
    return P().open(pick.id, pick.secret).then(function (lunch) {
      lunch.day = (saved && (!fromLink || sameAsSaved)) ? saved.day : stockholmDate(new Date());
      return joinLunch(lunch);
    }).catch(function (e) { planError(e && e.code ? e : { code: 'lunch_not_found' }); });
  }

  function renderLunchBanner() {
    var box = document.getElementById('lunch-banner');
    if (!box) return;
    var title = document.getElementById('lunch-title');
    var text = document.getElementById('lunch-text');
    var nameForm = document.getElementById('lunch-name');
    var share = document.getElementById('lunch-share');
    var outBtn = document.getElementById('lunch-out');
    var leave = document.getElementById('lunch-leave');
    var ok = document.getElementById('lunch-ok');

    if (!plan.lunch) {
      if (plan.ended) {
        box.hidden = false;
        box.classList.add('is-ended');
        title.textContent = tx('This lunch has ended');
        text.textContent = tx('Lunch links work for one day, and everything in them is deleted at midnight, on purpose. Here are today’s menus.');
        document.getElementById('lunch-goto').hidden = true;
        box.classList.remove('is-picked');
        nameForm.hidden = true; share.hidden = true; outBtn.hidden = true; leave.hidden = true; ok.hidden = false;
      } else {
        box.hidden = true;
      }
      return;
    }
    box.hidden = false;
    box.classList.remove('is-ended');
    ok.hidden = true; leave.hidden = false; outBtn.hidden = false; share.hidden = false;
    var host = hostName();
    var gp = plan.loaded ? groupPick() : null;
    var gpPlace = gp && placeById(gp.id);
    var go = document.getElementById('lunch-goto');
    go.hidden = !gpPlace;
    box.classList.toggle('is-picked', !!gpPlace);
    if (gpPlace) {
      title.textContent = tx('We’re going to {place}', { place: gpPlace.name });
      go.textContent = tx('Show {place}', { place: gpPlace.name });
      go.onclick = function () { goTo(gpPlace.id); };
    } else {
      title.textContent = plan.host ? tx('You’re planning lunch') : host ? tx('{name} is planning lunch', { name: host }) : tx('Planning lunch together');
    }
    if (!plan.loaded) {
      text.textContent = tx('Opening the lunch…');
    } else {
      var joined = [], notJoining = 0;
      if (myName()) { if (plan.out) notJoining++; else joined.push(tx('you')); }
      others().forEach(function (x) { if (x.data.out) notJoining++; else joined.push(x.data.name); });
      var line = (plan.out ? tx('You’re not joining today.')
        : gpPlace ? tx('Picked by {name}. Anyone can change it.', { name: gp.by })
        : tx('Heart the places you’d like.')) + ' ';
      line += joined.length ? tx('Eating: {names}.', { names: listNames(joined) }) : tx('Nobody has joined yet.');
      if (notJoining) line += ' ' + tx('{n} not joining today.', { n: notJoining });
      text.textContent = line;
    }
    var needsName = !myName();
    nameForm.hidden = !needsName;
    outBtn.textContent = plan.out ? tx('I’m joining after all') : tx('Not joining today');
    outBtn.setAttribute('aria-pressed', String(plan.out));
    outBtn.hidden = needsName;
  }

  // ----- the "Plan lunch together" dialog -----
  function openAsk() {
    var dlg = document.getElementById('ask');
    if (!dlg) return;
    var form = document.getElementById('ask-form');
    var sharePart = document.getElementById('ask-share');
    document.getElementById('ask-error').hidden = true;
    if (plan.lunch) {
      form.hidden = true;
      showShare();
    } else {
      form.hidden = false;
      sharePart.hidden = true;
      document.getElementById('ask-name').value = myName();
    }
    if (typeof dlg.showModal === 'function') dlg.showModal(); else dlg.setAttribute('open', '');
    var focus = plan.lunch ? document.getElementById('ask-copy') : document.getElementById('ask-name');
    if (focus) focus.focus();
  }

  function showShare() {
    var link = P().makeLink(plan.lunch);
    document.getElementById('ask-share').hidden = false;
    document.getElementById('ask-link').value = link;
    var native = document.getElementById('ask-native');
    native.hidden = !navigator.share;
    drawQr(document.getElementById('ask-qr'), link);
  }

  // QR code as an SVG drawn from the code's squares (qrcode-generator, MIT). Always dark on
  // light with a quiet border, in both themes, so every camera can read it.
  function drawQr(slot, text) {
    slot.textContent = '';
    if (!window.qrcode) { slot.hidden = true; return; }
    var qr = window.qrcode(0, 'M');
    qr.addData(text);
    qr.make();
    var n = qr.getModuleCount(), q = 4, size = n + q * 2, d = '';
    for (var r = 0; r < n; r++) {
      for (var c = 0; c < n; c++) if (qr.isDark(r, c)) d += 'M' + (c + q) + ' ' + (r + q) + 'h1v1h-1z';
    }
    var NS = 'http://www.w3.org/2000/svg';
    var svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 ' + size + ' ' + size);
    svg.setAttribute('width', '180');
    svg.setAttribute('height', '180');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('shape-rendering', 'crispEdges');
    var bg = document.createElementNS(NS, 'rect');
    bg.setAttribute('width', size); bg.setAttribute('height', size); bg.setAttribute('fill', '#FFFFFF');
    var path = document.createElementNS(NS, 'path');
    path.setAttribute('d', d); path.setAttribute('fill', '#1F1A2E');
    svg.appendChild(bg); svg.appendChild(path);
    slot.appendChild(svg);
    slot.hidden = false;
  }

  function wirePlanner() {
    plan.name = stored(NAME_KEY) || '';
    var dlg = document.getElementById('ask');
    if (!dlg) return;
    var ask = document.getElementById('ask-friends');
    var err = document.getElementById('ask-error');
    if (!P()) { ask.hidden = true; document.getElementById('plan-start').hidden = true; return; } // the planner script didn't load: menus still work
    ask.addEventListener('click', openAsk);
    document.getElementById('plan-start-btn').addEventListener('click', openAsk);
    document.getElementById('lunch-share').addEventListener('click', openAsk);
    document.getElementById('ask-close').addEventListener('click', function () { dlg.close(); });
    dlg.addEventListener('click', function (e) { if (e.target === dlg) dlg.close(); });

    document.getElementById('ask-form').addEventListener('submit', function (e) {
      e.preventDefault();
      var name = setMyName(document.getElementById('ask-name').value);
      if (!name) return;
      var btn = document.getElementById('ask-create');
      btn.disabled = true;
      btn.textContent = tx('Making the link…');
      err.hidden = true;
      P().create().then(function (lunch) {
        plan.ended = false;
        return joinLunch(lunch, { host: true }).then(function () {
          queueSave();
          document.getElementById('ask-form').hidden = true;
          showShare();
          document.getElementById('ask-copy').focus();
          announce(tx('Your lunch link is ready.'));
        });
      }).catch(function (e2) {
        err.textContent = {
          rate_limited: tx('Too many new lunches from here right now. Try again in a while.'),
          offline: tx('Couldn’t reach the server. Check your connection and try again.')
        }[e2 && e2.code] || tx('The link couldn’t be made. Try again in a moment.');
        err.hidden = false;
      }).then(function () {
        btn.disabled = false;
        btn.textContent = tx('Create link');
      });
    });

    document.getElementById('ask-native').addEventListener('click', function () {
      navigator.share({ title: tx('Lunch today?'), text: tx('Heart the places you’d like for lunch:'), url: document.getElementById('ask-link').value })
        .catch(function () { /* closed the share sheet */ });
    });
    document.getElementById('ask-copy').addEventListener('click', function () {
      var field = document.getElementById('ask-link');
      var btn = this;
      function done() { btn.textContent = tx('Copied'); announce(tx('Link copied.')); window.setTimeout(function () { btn.textContent = tx('Copy link'); }, 2000); }
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(field.value).then(done, function () { field.select(); });
      } else { field.select(); }
    });
    document.getElementById('ask-link').addEventListener('focus', function () { this.select(); });

    // The banner: your first name, not joining, leave
    document.getElementById('lunch-name').addEventListener('submit', function (e) {
      e.preventDefault();
      var name = setMyName(document.getElementById('lunch-name-input').value);
      if (!name) return;
      queueSave();
      renderLunchBanner();
      refreshLunch();
      announce(tx('Thanks, {name}. Your hearts are shared with the lunch.', { name: name }));
      var out = document.getElementById('lunch-out');
      if (out) out.focus();
    });
    document.getElementById('lunch-out').addEventListener('click', function () {
      plan.out = !plan.out;
      queueSave();
      refreshLunch();
      announce(plan.out ? tx('Marked as not joining today.') : tx('You’re joining. Your hearts count again.'));
    });
    document.getElementById('lunch-leave').addEventListener('click', function () {
      // Leaving tells the others you're not coming, then forgets the lunch on this phone
      plan.out = true;
      queueSave();
      window.setTimeout(function () {
        forgetLunch();
        refreshLunch();
        announce(tx('You left the lunch. Your hearts stay on this phone.'));
      }, 400);
    });
    document.getElementById('lunch-ok').addEventListener('click', function () {
      plan.ended = false;
      renderLunchBanner();
    });
  }

  // Scroll to a card and move focus to its name (shared by the jump list and the shortlist bar).
  // From the bar, your own hearts go to their copy in Your hearts when it's shown.
  function goTo(id, preferStrip) {
    var target = (preferStrip && document.getElementById('fav-' + id)) || document.getElementById('place-' + id);
    if (!target) return;
    var calm = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    target.scrollIntoView({ behavior: calm ? 'auto' : 'smooth', block: 'start' });
    var name = target.querySelector('.name');
    if (name) name.focus({ preventScroll: true });
    markJumped(target);
  }

  // "↑ Top" in the bottom-right corner once you've scrolled about a screen down.
  // Tapping it goes back to the top and puts focus on the page heading.
  function wireToTop() {
    var btn = document.getElementById('to-top');
    if (!btn) return;
    var ticking = false;
    function update() {
      ticking = false;
      btn.hidden = !state.pinnedShowing && window.scrollY < window.innerHeight * 0.9;
    }
    updateToTop = update;
    window.addEventListener('scroll', function () {
      if (!ticking) { ticking = true; window.requestAnimationFrame(update); }
    }, { passive: true });
    btn.addEventListener('click', function () {
      var calm = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      window.scrollTo({ top: 0, behavior: calm ? 'auto' : 'smooth' });
      var h = document.getElementById('heading');
      if (h) { h.setAttribute('tabindex', '-1'); h.focus({ preventScroll: true }); }
    });
    update();
  }

  // Show which card you jumped to: a thick Indigo ring with a soft Periwinkle glow around it
  // (a shape, not just a colour). The glow fades at once; the ring stays a few seconds, then fades.
  var jumpedTimer = null;
  function markJumped(card) {
    var old = document.querySelectorAll('.card.is-jumped, .card.is-jumped-out');
    for (var i = 0; i < old.length; i++) old[i].classList.remove('is-jumped', 'is-jumped-out');
    void card.offsetWidth;   // restart the glow if you jump to the same card again
    card.classList.add('is-jumped');
    clearTimeout(jumpedTimer);
    jumpedTimer = setTimeout(function () {
      card.classList.add('is-jumped-out');
      jumpedTimer = setTimeout(function () { card.classList.remove('is-jumped', 'is-jumped-out'); }, 800);
    }, 6000);
  }

  function render() {
    var list = document.getElementById('list');
    var summary = document.getElementById('summary');
    list.textContent = '';
    var jump = document.getElementById('jump');
    jump.textContent = '';
    document.getElementById('jump-box').hidden = true;
    var now = new Date();
    var today = stockholmDate(now);
    var wd = weekdayIndex(now);
    var weekend = wd === 0 || wd === 6;
    var week = isoWeek(today);
    var banner = document.getElementById('banner');
    banner.hidden = true;
    if (!state.data) return;

    var places = state.data.places.map(function (p) {
      var st = classify(p, today);
      var quiet = QUIET[st] ? { items: [], veg: false } : {};
      return Object.assign({}, p, { walk: walkMinutes(p), state: st }, quiet);
    });

    // Banner when no daily menu is from the lunch week we're in. At weekends the lunch week
    // is the one coming up, so last week's menus stay on screen with a clear notice.
    var lunchWeekStart = weekend ? addDays(weekStart(today), 7) : weekStart(today);
    var lunchWeek = isoWeek(lunchWeekStart);
    var daily = places.filter(function (p) { return p.kind !== 'fixed' && p.items && p.items.length; });
    var thisWeeks = daily.filter(function (p) { return p.menuDate && p.menuDate >= lunchWeekStart; });
    if (daily.length && !thisWeeks.length) {
      var latest = daily.map(function (p) { return p.menuDate; }).sort().pop();
      var fromWeek = latest ? isoWeek(latest) : null;
      banner.querySelector('.banner__title').textContent = tx('Menus for week {n} aren’t out yet', { n: lunchWeek });
      banner.querySelector('.banner__text').textContent = (fromWeek ? tx('Showing the latest menus, from week {n}.', { n: fromWeek }) : tx('Showing the latest menus we have.')) + ' ' +
        tx('They may have changed, so check the place’s own page before you walk over. New menus are read every weekday morning.');
      banner.hidden = false;
    }

    // Forget hearts for places that are no longer on the list
    var known = places.map(function (p) { return p.id; });
    state.hearts = state.hearts.filter(function (id) { return known.indexOf(id) !== -1; });
    state.sortHearts = state.sortHearts.filter(function (id) { return known.indexOf(id) !== -1; });
    var anyHearts = state.sortHearts.length > 0;
    function rank(id) { var i = state.sortHearts.indexOf(id); return i === -1 ? 999 : i; }
    renderShortlist();

    var order = { fresh: 0, stale: 1, fixed: 2, missing: 3, closed: 3, holiday: 3, redday: 3 };
    places.sort(function (a, b) {
      // in a lunch, most hearted first; then places with a menu, then by walking time.
      // Your own hearts aren't sorted up here any more: they have Your hearts at the top.
      if (anyHearts) {
        // (sortHearts is ordered by how many hearts each place had when you opened the page)
        var h = rank(a.id) - rank(b.id);
        if (h) return h;
      }
      var w = (a.walk == null ? 99 : a.walk) - (b.walk == null ? 99 : b.walk);
      if (state.here && w) return w;   // Near me: simply nearest first
      var s = order[a.state] - order[b.state];
      if (s) return s;
      return w;
    });

    state.placesNow = places;
    var shown = places.filter(matchesFilters);
    renderHearts();
    showPorkNote(shown);

    var freshCount = places.filter(function (p) { return p.state === 'fresh'; }).length;
    // One quiet line under the heading: the day and week number, then what's on today
    var dayWeek = capital(weekdayName(now)) + ', ' + tx('week {n}', { n: week });
    var phone = window.matchMedia && window.matchMedia('(max-width: 759px)').matches;
    summary.textContent = dayWeek + ' · ' + tx('{n} places', { n: places.length }) + ' · ' + (weekend
      ? tx('no weekday lunch today')
      : tx('{n} with today’s menu', { n: freshCount }));
    if (state.here) summary.textContent += ' · ' + tx('nearest to you first');
    else if (!phone) summary.textContent += ' · ' + tx('sorted by walking time') + (anyHearts ? ' · ' + tx('most hearted first') : '');

    if (!shown.length) {
      addEmpty(list, tx('No places match these filters. Turn one off to see more.'));
      return;
    }
    shown.forEach(function (p) { list.appendChild(card(p)); });
    fillJump(jump, shown);
  }

  // Quick list of the places shown, in page order; tapping a name jumps to its card.
  // Folded behind "Jump to a place" on a phone (27 names fill the first screen), open on a computer.
  function fillJump(jump, shown) {
    var box = document.getElementById('jump-box');
    if (shown.length < 2) return;
    document.getElementById('jump-toggle').textContent = tx('Jump to a place') + ' (' + shown.length + ')';
    shown.forEach(function (p, i) {
      // Each name and its following dot stay together, so a line never starts with a dot
      var item = document.createElement('span');
      item.className = 'jump__item';
      var a = document.createElement('a');
      a.className = 'jump__link';
      a.href = '#place-' + p.id;
      a.textContent = p.name;
      a.addEventListener('click', function (e) { e.preventDefault(); goTo(p.id); });
      item.appendChild(a);
      if (i < shown.length - 1) {
        var sep = document.createElement('span');
        sep.className = 'jump__sep';
        sep.setAttribute('aria-hidden', 'true');
        sep.textContent = '·';
        item.appendChild(sep);
      }
      jump.appendChild(item);
      jump.appendChild(document.createTextNode(' '));
    });
    box.hidden = false;
  }

  function capital(s) { return s.charAt(0).toUpperCase() + s.slice(1); }

  // A place's own words from places.json (note, price) in the chosen language. Dishes are never translated.
  // Two texts are part fixed, part number: "From 129 kr" and Masala's "Menu 3 of 4 this week. …".
  function placeText(text) {
    var from = /^From (\d.*)$/.exec(text);
    if (from) return tx('From {price}', { price: from[1] });
    var menu = /^Menu (\d) of 4 this week\. (.+)$/.exec(text);
    if (menu) return tx('Menu {n} of 4 this week.', { n: menu[1] }) + ' ' + tx(menu[2]);
    return tx(text);
  }

  function addEmpty(list, text) {
    var p = document.createElement('p');
    p.className = 'empty';
    p.textContent = text;
    list.appendChild(p);
  }

  function card(p) {
    var node = document.getElementById('card-tpl').content.firstElementChild.cloneNode(true);
    node.id = 'place-' + p.id;
    var name = node.querySelector('.name');
    name.textContent = p.name;
    if (p.url) name.href = p.url; else name.removeAttribute('href');
    node.querySelector('.walk').textContent = p.walk != null ? p.walk + ' min' + (state.here ? ' ' + tx('from you') : '') : '';

    // Heart: an outlined heart; once tapped it fills (a change of shape, not just colour)
    // on a Periwinkle background. Screen readers hear "on your shortlist".
    updateHeart(node, p);
    node.querySelector('.heart').addEventListener('click', function () { toggleHeart(p, node); });

    // Price row: the lunch price and what comes with it, or an honest "not on their site"
    var amount = node.querySelector('.price-amount');
    var incl = node.querySelector('.price-incl');
    if (p.price) {
      amount.textContent = placeText(p.price);
      incl.textContent = p.includes ? tx('incl. {what}', { what: tx(p.includes) }) : '';
    } else {
      node.querySelector('.price-row').classList.add('is-unknown');
      amount.textContent = tx('Price not on their site');
    }

    var ul = node.querySelector('.dishes');
    var note = node.querySelector('.note');
    var fresh = node.querySelector('.fresh');

    if (p.state === 'fixed') {
      node.classList.add('is-fixed');
      note.textContent = placeText(p.note || 'Same menu every day');
    } else if (QUIET[p.state]) {
      // Nothing to buy today, so no dishes and no price: only why, in words.
      node.classList.remove('is-fixed');
      node.classList.add('is-missing');
      node.querySelector('.price-row').remove();
      fresh.classList.add('is-missing');
      if (p.state === 'closed') {
        note.textContent = tx('Closed today.') + (p.closed.until ? ' ' + backOn(p.closed.until) : '');
        fresh.textContent = tx('Their page says: “{note}”', { note: p.closed.note });
      } else if (p.state === 'redday') {
        note.textContent = tx('Red day. Probably closed today.');
        fresh.textContent = p.url ? tx('Their own page may say more.') : '';
      } else {
        var weekStartIso = weekStart(stockholmDate(new Date()));
        var thisWeek = p.menuDate && p.menuDate >= weekStartIso;
        note.textContent = p.holiday.kind === 'red'
          ? tx('Red day. Probably closed today.')
          : (thisWeek ? tx('No menu today.') : tx('No menu this week.')) + ' ' + tx('Probably closed for the holidays.');
        fresh.textContent = p.url ? tx('Their own page may say more.') : '';
      }
    } else if (p.state === 'missing') {
      node.classList.add('is-missing');
      note.textContent = tx('No menu found today.');
      fresh.classList.add('is-missing');
      fresh.textContent = p.url ? tx('Their own page may have it.') : '';
    } else {
      (p.items || []).forEach(function (it) {
        if (state.filters.nopork && dishIsPork(it)) return;
        ul.appendChild(dishItem(it));
      });
      foldDishes(node, ul, p);
      if (p.note) note.textContent = placeText(p.note);
      if (p.state === 'fresh') {
        fresh.textContent = tx('Updated {time}', { time: stockholmTime(new Date(p.readAt)) }) + (p.readBy === 'ai' ? ' · ' + tx('read automatically') : '');
      } else {
        fresh.classList.add('is-stale');
        // "From Thursday" this week, "From last Friday" if it's from an earlier week
        var from = tx('From an earlier day');
        var now = new Date(), today = stockholmDate(now);
        if (p.menuDate) {
          var menuDay = new Date(p.menuDate + 'T12:00:00Z');
          var daysAgo = Math.round((new Date(today + 'T12:00:00Z') - menuDay) / 86400000);
          var todayIdx = weekdayIndex(now) || 7;
          from = tx(daysAgo >= todayIdx ? 'From last {day}' : 'From {day}', { day: weekdayName(menuDay) });
        }
        fresh.textContent = from + ' · ' + tx('may have changed') + (p.readBy === 'ai' ? ' · ' + tx('read automatically') : '');
      }
    }
    if (!QUIET[p.state]) addMenuPicture(node, p);
    addLinks(node, p);
    return node;
  }

  // A menu that only exists as a picture: a small preview (saved on this site, so the
  // restaurant never sees who's looking) that opens full size in a dialog.
  function addMenuPicture(node, p) {
    if (!p.image || !p.image.src) return;
    var btn = node.querySelector('.menu-pic');
    var img = btn.querySelector('.menu-pic__img');
    img.src = p.image.src;
    var when = p.image.updated ? ' · ' + tx('updated {date}', { date: shortDate(p.image.updated) }) : '';
    btn.querySelector('.menu-pic__label').textContent = tx('Menu picture from their site') + when + ' · ' + tx('tap to enlarge');
    btn.setAttribute('aria-label', tx('Show the menu picture from {place} full size', { place: p.name }));
    btn.hidden = false;
    btn.addEventListener('click', function () { openPicture(p); });
  }

  function openPicture(p) {
    var dlg = document.getElementById('pic-view');
    if (!dlg || typeof dlg.showModal !== 'function') { window.open(p.image.src, '_blank', 'noopener'); return; }
    document.getElementById('pic-view-title').textContent = p.name + ' · ' + tx('menu');
    var img = document.getElementById('pic-view-img');
    img.src = p.image.src;
    img.alt = tx('Picture of the menu at {place}, from their website', { place: p.name });
    var src = document.getElementById('pic-view-source');
    src.href = p.image.from || p.url || '#';
    dlg.showModal();
  }

  function shortDate(iso) {
    var d = new Date(iso + 'T12:00:00Z');
    return d.toLocaleDateString(LOCALE, { day: 'numeric', month: 'short', timeZone: 'Europe/Stockholm' });
  }

  (function setUpPictureView() {
    var dlg = document.getElementById('pic-view');
    if (!dlg) return;
    document.getElementById('pic-view-close').addEventListener('click', function () { dlg.close(); });
    // Tap outside the picture to close
    dlg.addEventListener('click', function (e) { if (e.target === dlg) dlg.close(); });
  })();


  // One dish, in three lines so a long menu can be scanned:
  //   FIRE · 🥦 VEG          station or category, small caps (left out when there is none)
  //   Grillat kycklinglårfilé   the dish itself
  //   rostad potatis · piri piri sås · grönkålsceasar   what comes with it, quieter
  function dishItem(it) {
    var li = document.createElement('li');

    var text = it.text.trim();
    var label = '';
    var m = text.match(/^([^:]{2,22}):\s+(.+)$/);
    if (m) { label = m[1].trim(); text = m[2].trim(); }

    // Restaurants call it "VEG", "Vegetarisk", "Vegetariskt", "Vegetarian"… We always say
    // "Veg 🥦" (and "Vegan 🌱" for vegan), so the word is dropped from their label and any
    // rest of it ("Vegetarisk Poke bowl" → "Poke bowl") stays as the category.
    var leadMatch = label.match(VEG_LEAD);
    var labelSaysVegan = !!(leadMatch && /^vegan/i.test(leadMatch[1]));
    if (leadMatch) label = label.slice(leadMatch[0].length).trim();

    var isVegan = it.diet === 'vegan' || labelSaysVegan || /\bvegan/i.test(it.text);
    var isVeg = isVegan || it.diet === 'veg' || !!leadMatch;
    if (isVeg) li.setAttribute('data-veg', '');

    // Tag line: the station or category, plus "Veg 🥦" or "Vegan 🌱" (never the emoji alone)
    if (label || isVeg) {
      var tag = document.createElement('p');
      tag.className = 'dish-tag';
      if (label) tag.appendChild(document.createTextNode(label));
      if (isVeg) {
        if (label) tag.appendChild(document.createTextNode(' · '));
        tag.appendChild(document.createTextNode(isVegan ? 'Vegan ' : 'Veg '));
        tag.appendChild(emojiNode(isVegan ? '🌱' : '🥦', isVegan ? tx('vegan') : tx('vegetarian')));
      }
      li.appendChild(tag);
    }

    // Split the dish from its sides at the first " · ", " – ", " - " or "serveras med"
    var split = splitDish(text);
    var head = document.createElement('p');
    head.className = 'dish-name';
    var name = document.createElement('span');
    name.textContent = split.name;
    if (!isVeg && dishIsPork(it)) {
      li.setAttribute('data-pork', '');
      var pig = emojiNode('🐷', tx('looks like pork'));
      pig.classList.add('pork');
      name.appendChild(pig);
    }
    head.appendChild(name);
    if (it.price) {
      var price = document.createElement('span');
      price.className = 'dish-price';
      price.textContent = it.price;
      head.appendChild(price);
    }
    li.appendChild(head);
    if (split.sides) {
      var sides = document.createElement('p');
      sides.className = 'dish-sides';
      sides.textContent = split.sides;
      li.appendChild(sides);
    }
    return li;
  }

  // Long menus fold after the first few dishes, with "Show all 8 dishes" underneath.
  // With the Veg filter on, vegetarian and vegan dishes always stay visible.
  function foldDishes(node, ul, p) {
    var btn = node.querySelector('.more');
    var items = Array.prototype.slice.call(ul.children);
    var hideable = items.filter(function (li, i) {
      return i >= FOLD_AFTER && !(state.filters.veg && li.hasAttribute('data-veg'));
    });
    if (hideable.length < 2) return; // folding away a single dish saves nothing
    var listId = 'dishes-' + p.id;
    ul.id = listId;
    btn.setAttribute('aria-controls', listId);
    btn.hidden = false;
    function apply() {
      var open = !!state.open[p.id];
      hideable.forEach(function (li) { li.hidden = !open; });
      btn.setAttribute('aria-expanded', String(open));
      btn.textContent = open ? tx('Show fewer dishes') : tx('Show all {n} dishes', { n: items.length });
    }
    btn.addEventListener('click', function () { state.open[p.id] = !state.open[p.id]; apply(); });
    apply();
  }

  function splitDish(text) {
    // "(Pad Thai) Wokade risnudlar…": drop a bracketed name that only repeats the label
    text = text.replace(/^\([^)]{2,30}\)\s+/, '');
    var name = text, rest = '';
    var seps = [' · ', ' – ', ' - ', ' — '];
    var cut = -1, len = 0;
    seps.forEach(function (sep) {
      var i = text.indexOf(sep);
      if (i > 2 && (cut < 0 || i < cut)) { cut = i; len = sep.length; }
    });
    if (cut > 0) {
      name = text.slice(0, cut);
      // The remaining dashes are a list of sides: show them with middle dots
      rest = text.slice(cut + len).replace(/\s+[–—-]\s*|\s*–\s+/g, ' · ');
    } else {
      // Otherwise cut at the earliest of ", ", " serveras med ", " med " (kept: it reads as a sentence)
      var best = null;
      [[/,\s+(serveras med\s+)?/i, false], [/\s+serveras med\s+/i, false], [/\s+(med|with)\s+/i, true]].forEach(function (r) {
        var m = text.match(r[0]);
        if (m && m.index >= 3 && m.index <= 60 && (!best || m.index < best.index)) best = { index: m.index, m: m, keep: r[1] };
      });
      if (best) {
        name = text.slice(0, best.index);
        rest = text.slice(best.index + best.m[0].length);
        if (best.keep) rest = best.m[1].toLowerCase() + ' ' + rest;
      }
    }
    name = name.replace(/[,\s]+$/, '').trim();
    rest = rest.replace(/\s+·\s+/g, ' · ').replace(/[.\s]+$/, '').trim();
    return { name: name.charAt(0).toUpperCase() + name.slice(1), sides: rest };
  }

  // Links at the bottom of every card: the place's own lunch page and where it is on a map.
  // Both open in a new tab; the map link only carries the place's position, nothing about you.
  function addLinks(node, p) {
    var row = node.querySelector('.links');
    if (p.url) row.appendChild(linkTo(p.url, tx('Lunch page'), tx('Open the lunch page of {place}', { place: p.name })));
    if (typeof p.lat === 'number' && typeof p.lon === 'number') {
      var map = 'https://www.openstreetmap.org/?mlat=' + p.lat + '&mlon=' + p.lon + '#map=18/' + p.lat + '/' + p.lon;
      row.appendChild(linkTo(map, tx('Map'), tx('Show {place} on OpenStreetMap', { place: p.name })));
    }
    if (!row.children.length) row.hidden = true;
  }
  function linkTo(href, text, label) {
    var a = document.createElement('a');
    a.className = 'links__a';
    a.href = href;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    a.setAttribute('aria-label', label + ' ' + tx('(opens in a new tab)'));
    a.textContent = text + ' ↗';
    return a;
  }

  function emojiNode(char, label) {
    var span = document.createElement('span');
    span.className = 'emoji';
    span.setAttribute('role', 'img');
    span.setAttribute('aria-label', label);
    span.textContent = char;
    return span;
  }

  // The 🐷 is a guess, so the page says so whenever a pig is shown or the filter is on.
  function showPorkNote(shown) {
    var note = document.getElementById('pork-note');
    if (!note) return;
    var anyPig = shown.some(function (p) {
      return p.state !== 'fixed' && p.state !== 'missing' && (p.items || []).some(dishIsPork);
    });
    note.textContent = '';
    if (!state.filters.nopork && !anyPig) { note.hidden = true; return; }
    if (state.filters.nopork) {
      note.appendChild(document.createTextNode(tx('Hiding dishes that look like pork (')));
      note.appendChild(emojiNode('🐷', tx('pig')));
      note.appendChild(document.createTextNode('), '));
    } else {
      note.appendChild(emojiNode('🐷', tx('pig')));
      note.appendChild(document.createTextNode(tx(' = looks like pork, ')));
    }
    note.appendChild(document.createTextNode(tx('guessed from the dish name. Ask to be sure.')));
    note.hidden = false;
  }

  function wireFilters() {
    document.querySelectorAll('[data-filter]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var key = btn.getAttribute('data-filter');
        state.filters[key] = !state.filters[key];
        btn.setAttribute('aria-pressed', String(state.filters[key]));
        render();
      });
    });
  }

  function load() {
    return fetch('data/menus.json', { cache: 'no-store' })
      .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
      .then(function (data) { state.data = data; })
      .catch(function () {
        document.getElementById('summary').textContent = tx('Today’s menus couldn’t be loaded. Check your connection and reload the page.');
      });
  }

  // The shared Ellenial ☰ (ellenial-settings.js, 8–15 Dec 2026): Settings with the
  // language (ellenial-lang.js) and the theme.
  function mountThemeSwitch() {
    var slot = document.getElementById('menu-slot');
    if (!slot || !window.EllenialSettings) return;
    slot.replaceWith(window.EllenialSettings.button({ label: tx('Settings'), onclick: function () {
      window.EllenialSettings.open({
        title: tx('Settings'), done: tx('Done'), close: tx('Close'), saved: tx('Saved on this phone only.'),
        lang: { label: tx('Language'), hint: tx('Auto follows your phone.'), get: window.EllenialLang.get, set: window.EllenialLang.set },
        about: [tx('Menus come from each restaurant’s site, so check theirs before you walk over.')],
        theme: { label: tx('Theme'), hint: tx('Auto follows your phone.'), labels: { auto: tx('Auto'), light: tx('Light'), dark: tx('Dark') } }
      });
    } }));
  }

  // "Near me" (decided 11 Nov 2026): one tap, the browser asks first, walking times and order
  // then count from where you are. The position stays on this phone: nothing is sent or saved,
  // and the next visit starts from Science Park again. Over about 2 km away it stays on Science Park.
  var NEAR_ME_MAX_M = 2000;
  function wireNearMe() {
    var btn = document.getElementById('near-me');
    var note = document.getElementById('here-note');
    if (!btn || !note || !navigator.geolocation) return;
    btn.hidden = false;
    var asking = false;
    function say(text) { note.textContent = text; note.hidden = !text; }
    function setHere(here) {
      state.here = here;
      btn.setAttribute('aria-pressed', String(!!here));
      render();
    }
    btn.addEventListener('click', function () {
      if (asking) return;
      if (state.here) {
        setHere(null);
        say('');
        announce(tx('Walking times are from Lindholmen Science Park again.'));
        return;
      }
      asking = true;
      say(tx('Finding where you are…'));
      navigator.geolocation.getCurrentPosition(function (pos) {
        asking = false;
        var here = { lat: pos.coords.latitude, lon: pos.coords.longitude };
        var away = metresBetween(ORIGIN, here);
        if (away > NEAR_ME_MAX_M) {
          var km = Math.round(away / 1000);
          say(tx('You’re about {km} km from Lindholmen, so walking times stay from Lindholmen Science Park.', { km: km < 1 ? 1 : km }));
          return;
        }
        setHere(here);
        say(tx('Walking times are now from where you are. Your location stays on this phone and isn’t saved. Tap Near me again for Science Park.'));
      }, function () {
        asking = false;
        say(tx('Couldn’t get your location, so walking times stay from Lindholmen Science Park. You can allow location in your browser and tap Near me again.'));
      }, { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 });
    });
  }

  function wireShortlist() {
    state.hearts = loadHearts();
    state.sortHearts = [];   // only a lunch link sorts the list (most hearted first); your own hearts get the strip
    // The jump list starts open on a computer and folded on a phone, and folded on both
    // once you've pinned something (Your hearts is then what you came back for)
    var box = document.getElementById('jump-box');
    if (box && !state.hearts.length && window.matchMedia && window.matchMedia('(min-width: 760px)').matches) box.open = true;
    var clear = document.getElementById('shortlist-clear');
    var stripClear = document.getElementById('hearts-clear');
    if (stripClear && clear) stripClear.addEventListener('click', function () { clear.click(); });
    if (clear) clear.addEventListener('click', function () {
      state.hearts = [];
      saveHearts();
      keepStill(null, function () {
        document.querySelectorAll('#list .card').forEach(function (node) {
          var p = (state.data.places || []).filter(function (x) { return 'place-' + x.id === node.id; })[0];
          if (p) updateHeart(node, p);
        });
        renderHearts();
      });
      renderShortlist();
      queueSave();
      announce(tx('Your hearts are cleared.'));
      var first = document.querySelector('.card .heart');
      if (first) first.focus({ preventScroll: true });
    });
  }

  mountThemeSwitch();
  wireFilters();
  wireShortlist();
  wireNearMe();
  wirePlanner();
  wireToTop();
  render();
  // The menus and (when you're in a lunch) everyone's hearts arrive together, so the cards
  // are placed once, most hearted first. A slow server never holds the menus back for long.
  var lunchReady = startLunch();
  var patience = new Promise(function (resolve) { window.setTimeout(resolve, 4000); });
  Promise.all([load(), Promise.race([lunchReady, patience])]).then(function () {
    if (plan.lunch && plan.loaded) {
      state.sortHearts = groupPlaceIds();
      var gp = groupPick();
      if (gp) state.sortHearts = [gp.id].concat(state.sortHearts.filter(function (id) { return id !== gp.id; }));
    }
    render();
    renderLunchBanner();
  });
})();
