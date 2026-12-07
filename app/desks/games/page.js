// The Games desk page (#games, G-5): the world with this week's quest path, and today's game
// window with the progress panel beside it. Today's game comes from GET /api/games/today; Snow's
// rounds live in GET/PUT /api/games/progress (one line per round, saved item by item: the server
// unions by key, so sending this tab's own lines again is harmless). The logic is in page-lib.js and
// the markup in page-html.js (both pure, both tested); this file fetches, keeps the state, mounts the
// game window (window.js) and wires the buttons. Agent text reaches the page only through
// textContent or page-html.js, which escapes it.
//
// Entering shows the map. Today's stop, the big button and the capsule's Play open the play view;
// "See the map" brings the map back, and leaving the window (the map, closing the page, the tab
// going away) calls its finish() first, so a round that got stuck and was abandoned still records.
// The rail's "Your progress" and "Milestones" open the progress view (G-6: progress-lib.js and
// progress-html.js), in the look Snow last chose, A (the climb) or B (the card), remembered in
// localStorage under LOOK_KEY; "Today's game" and the capsule's "Back to today" return to the map.
// Snow keeps The Desk open in more than one place: opening the page, and the tab coming back (sync,
// from app.js), reload the progress when nothing here is waiting to be saved, and the summary is
// read back from the server after every save, so the rank is the server's.
// The chessboard in the room (G-7) reads signals(): the house calls load() as it starts and sync()
// on every catch-up round while this page is hidden, so the board says whether today's game is
// waiting or done before Games is ever opened (board-lib.js turns the signals into words).
import { GET_TIMEOUT, createStateClient, newestAnswer, timeoutSignal } from '../../lib.js';
import { createGameWindow } from './window.js';
import { rewardText } from './round-lib.js';
import {
  asideView, blankProgress, dayLine, isCalendarDate, mapLine, nextRound, normalizeProgress, playLabel, pathPoints, roundKey, slotState, solvedCount, stopToast,
  stopsFor, streakText, todayStop, torontoDate, wilaLineFor,
} from './page-lib.js';
import { asideHtml, noGameHtml, pathSvg, rankPillHtml, stopsHtml, streakPillHtml, toggleLabel, weekCardHtml, weekendSwitchHtml } from './page-html.js';
import { LOOK_KEY, lookOf, progressView } from './progress-lib.js';
import { lookSwitchHtml, progressHtml } from './progress-html.js';

const TODAY_URL = '/api/games/today';
const PROGRESS_URL = '/api/games/progress';

const $ = (s) => document.querySelector(s);
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const TITLE = { map: 'Ready to play, Snow?', play: 'Ready to play, Snow?', progress: 'Your climb so far, Snow' };

// The look Snow chose for the progress page, from localStorage (which may be off or full: then the climb, and the choice holds for the session).
function readLook() {
  try {
    return lookOf(localStorage.getItem(LOOK_KEY));
  } catch {
    return 'a';
  }
}
function keepLook(look) {
  try {
    localStorage.setItem(LOOK_KEY, look);
  } catch {
    /* the choice holds for the session */
  }
}
const minutesOf = (day) => (isObj(day) && Number.isInteger(day.time_limit_s) && day.time_limit_s > 0 ? Math.max(1, Math.round(day.time_limit_s / 60)) : 0);

// A GET that hasn't answered in 10 s counts as failed (lib.js's GET_TIMEOUT), so a stuck one can't
// keep a catch-up round running.
async function getJson(url) {
  const r = await fetch(url, { cache: 'no-store', signal: timeoutSignal(GET_TIMEOUT) });
  if (!r.ok) throw new Error(`GET ${url} answered ${r.status}`);
  return r.json();
}

/**
 * @param {{
 *   toast: (msg: string, actLabel?: string, act?: () => void) => void,
 *   isReady?: () => boolean,  the house has finished its first loads (app.js's ready); gates the catch-up calls
 *   phase?: () => 'morning' | 'golden' | 'night',  the light (app.js's phase(): the Preview chip or the sun)
 *   now?: () => number,       the clock, in ms
 * }} options
 */
export function createGamesPage({ toast, isReady = () => true, phase = () => 'morning', now = Date.now }) {
  let today = null; // GET /api/games/today's answer { date, weekday, today, long, sources }, or null
  let P = blankProgress(); // the progress as last loaded: { history, summary }
  const ownLines = {}; // the rounds this tab recorded, by key (what it saves)
  let view = 'map'; // 'map' | 'play' | 'progress'
  let look = readLook(); // the progress page's look: 'a' (the climb) | 'b' (the card)
  let slot = 'day'; // 'day' | 'long' (the weekend's switch)
  let mode = 'solo'; // remembered for the session; the window's chips change it
  let win = null; // the mounted game window, while the play view is up
  let loaded = false; // the first load has finished (well or not)
  let loading = null; // the first load on its way
  let progressFailed = false; // the progress couldn't be read and no later read has worked: the progress page says so (its climb is blank, not hers)

  const store = createStateClient({
    url: PROGRESS_URL,
    normalize: normalizeProgress,
    empty: blankProgress,
    getState: () => ({ desk: 'games', history: ownLines }),
    onSaveFail: () => toast('I couldn’t save that round just now. I’ll keep it here and keep trying.'),
    onTooLarge: () => toast('Your Games progress has reached The Desk’s 1 MB limit, so this round isn’t saved.'),
  });
  // Leaving the page: a stuck round still records, and what is waiting goes out with keepalive.
  window.addEventListener('pagehide', () => {
    if (win) win.finish();
    store.flushOnExit();
  });

  const section = () => $('#games');
  const showing = () => !section().hidden;

  /* ---------- loading ---------- */

  async function loadProgress() {
    const r = await store.load();
    P = r.state;
    progressFailed = !r.ok;
    if (!r.ok) toast('I couldn’t open your Games progress, so rounds won’t be saved for now. Try reloading in a bit.', 'Reload', () => location.reload());
  }
  // Two fetches of today can overlap (the tab coming back while the page opens): only the newest
  // answer is used, so a slow older one never brings back a file that has since turned live.
  const todayAnswers = newestAnswer();
  async function loadToday() {
    const take = todayAnswers.start();
    try {
      const d = await getJson(TODAY_URL);
      if (take()) today = isObj(d) ? d : null;
    } catch {
      /* keep what we had */
    }
  }
  // The first load (today's game and the progress), once. The room calls it as the house starts, so
  // the chessboard knows today's state before Games is opened (signals); open() awaits the same
  // promise, and a call once it has loaded answers at once (refresh and sync fetch again). It never
  // throws: loadToday keeps what it had and loadProgress says so (the toast the News desk's first
  // load also shows in the room), and the next catch-up round tries both again.
  function load() {
    if (loaded) return Promise.resolve();
    loading ??= Promise.all([loadToday(), loadProgress()]).then(() => {
      loaded = true;
      loading = null;
    });
    return loading;
  }
  function applyProgress(fresh) {
    P = fresh;
  }
  // The progress, fresh: reloaded when nothing here is waiting to be saved, or, if the first load
  // failed (the server was down as the page opened), loaded now. Rounds recorded while saving was
  // off are sent once it is on.
  async function freshProgress() {
    const r = await store.catchUp(applyProgress);
    if (r.ok) progressFailed = false;
    if (r.ok && r.loaded && Object.keys(ownLines).length) store.save();
    return r.ok;
  }

  /* ---------- what to draw ---------- */

  const history = () => ({ ...P.history, ...ownLines });
  const stops = () => stopsFor({ date: today?.date ?? torontoDate(now()), history: history(), kind: isObj(today?.today) ? today.today.kind : '' });
  const weekend = () => isObj(today) && isObj(today.long);
  const currentDay = () => (isObj(today) ? (slot === 'long' && weekend() ? today.long : isObj(today.today) ? today.today : null) : null);
  const playing = () => !!win && win.state().status === 'playing';

  /* ---------- drawing ---------- */

  // The progress page's view: the summary and the lists as loaded, this tab's own lines included in the history.
  const progress = () => progressView({ summary: P.summary, history: history(), ladder: P.ladder, catalog: P.badge_catalog, today: today?.date ?? torontoDate(now()), failed: progressFailed });

  function renderCapsule(st) {
    const day = currentDay();
    const todays = todayStop(st);
    $('#gamesTitleText').textContent = TITLE[view] || TITLE.map;
    if (view === 'progress') {
      const pv = progress();
      $('#gamesDay').textContent = pv.dayLine;
      $('#gamesWila').textContent = pv.wila;
    } else {
      $('#gamesDay').textContent = today ? dayLine({ date: today.date, slot, sources: today.sources, day }) : loaded ? 'Today’s game couldn’t be fetched. I’ll try again when you come back.' : 'Finding today’s game…';
      $('#gamesWila').textContent = wilaLineFor(day, todays ? todays.state : 'today');
    }
    const aside = asideView(P.summary, st);
    $('#gamesRank').innerHTML = rankPillHtml(aside.rank);
    $('#gamesStreak').innerHTML = streakPillHtml(streakText(P.summary));
    $('#gamesToggle').textContent = toggleLabel(view);
  }

  function renderMap(st) {
    $('#gamesPath').innerHTML = pathSvg(pathPoints(st));
    $('#gamesStops').innerHTML = stopsHtml(st);
    const todays = todayStop(st);
    $('#gamesWeekBody').innerHTML = weekCardHtml({ mapLine: mapLine(st), solved: solvedCount(st), playLabel: playLabel(todays ? todays.day : 'mon', todays ? todays.state : 'today') });
  }

  function renderAside(st) {
    $('#gamesAside').innerHTML = asideHtml(asideView(P.summary, st));
  }

  // The progress page, in the chosen look, from what is loaded now (redrawn with every render, so a
  // catch-up or a round just recorded shows at once).
  function renderProgress() {
    $('#gamesLook').innerHTML = lookSwitchHtml(look);
    $('#gamesProgressBody').innerHTML = progressHtml(progress(), look);
  }

  // The rail: "Today's game" is current on the map and while playing; "Your progress" and "Milestones" (the same page, scrolled) on the progress view.
  function renderRail() {
    for (const b of $('#gamesRail').querySelectorAll('[data-games-go]')) {
      const on = b.dataset.gamesGo === 'today' ? view !== 'progress' : view === 'progress';
      if (on) b.setAttribute('aria-current', 'true');
      else b.removeAttribute('aria-current');
    }
  }

  function renderSwitch() {
    $('#gamesSwitch').innerHTML = weekend() ? weekendSwitchHtml(slot, { disabled: playing(), dayMinutes: minutesOf(today.today), longMinutes: minutesOf(today.long) }) : '';
  }
  // The switch waits while a round is playing. The window redraws itself when a round ends (solved,
  // stuck, the answer shown, a retry), so its container's children are watched and the switch's
  // state set in place, without a redraw that would take the keyboard off it.
  function syncSwitch() {
    const off = playing();
    for (const b of $('#gamesSwitch').querySelectorAll('[data-slot]')) {
      if (off) b.setAttribute('aria-disabled', 'true');
      else b.removeAttribute('aria-disabled');
    }
  }
  new MutationObserver(syncSwitch).observe($('#gamesWindow'), { childList: true });

  // Everything but the game window itself (a playing round is never redrawn from here). Redrawing
  // replaces the buttons: the keyboard focus goes back to the same stop, switch button or button.
  function render() {
    const s = section();
    const a = document.activeElement;
    let again = '';
    if (a && s.contains(a)) {
      if (a.dataset.stop) again = `[data-stop="${CSS.escape(a.dataset.stop)}"]`;
      else if (a.dataset.slot) again = `[data-slot="${CSS.escape(a.dataset.slot)}"]`;
      else if (a.dataset.look) again = `[data-look="${CSS.escape(a.dataset.look)}"]`;
      else if (a.dataset.rank) again = `[data-rank="${CSS.escape(a.dataset.rank)}"]`;
      else if (a.dataset.badge) again = `[data-badge="${CSS.escape(a.dataset.badge)}"]`;
      else if (a.hasAttribute('data-games-play')) again = '[data-games-play]';
    }
    s.dataset.phase = phase();
    s.dataset.gamesView = view;
    s.dataset.gamesLook = look;
    $('#gamesPlay').hidden = view !== 'play';
    $('#gamesWeek').hidden = view !== 'map';
    $('#gamesProgress').hidden = view !== 'progress';
    const st = stops();
    renderRail();
    renderCapsule(st);
    renderMap(st);
    renderAside(st);
    if (view === 'progress') renderProgress();
    mountIfWaiting();
    renderSwitch();
    if (again && !s.contains(document.activeElement)) {
      const el = s.querySelector(again);
      if (el) el.focus({ preventScroll: true });
    }
  }

  /* ---------- the game window ---------- */

  function mountWindow() {
    leaveWindow();
    const box = $('#gamesWindow');
    const day = currentDay();
    if (!day) {
      box.innerHTML = noGameHtml();
      return;
    }
    const round = nextRound(history(), day.date, slot);
    win = createGameWindow(box, { day, slot, mode, round, now, onRound, onMode: (m) => { mode = m; } });
  }
  // Play pressed before today's game had landed (or while nothing could be served): the play view
  // holds the "no game" card and no window. Once a day is here, any redraw (the first load landing,
  // a refresh with a late file turned live) mounts it. A mounted window is never touched from here.
  function mountIfWaiting() {
    if (view === 'play' && !win && currentDay()) mountWindow();
  }
  // Leaving the window: a stuck round records (finish), then the clock stops and the box empties.
  function leaveWindow() {
    if (!win) return;
    const w = win;
    win = null;
    w.finish();
    w.unmount();
    $('#gamesWindow').innerHTML = '';
  }

  // A round ended: keep its line, save it, say what it earned, and redraw (today turns solved at
  // once). Once the save has landed, the summary is read back from the server and the rank redrawn.
  function onRound(line) {
    const key = roundKey(line);
    if (!key) return;
    ownLines[key] = line;
    store.save();
    toast(rewardText(line));
    if (showing()) render();
    store
      .whenIdle()
      .then(freshProgress)
      .then(() => {
        if (showing()) render();
      })
      .catch(() => {});
  }

  /* ---------- the three views ---------- */

  function showPlay() {
    if (view !== 'play') {
      view = 'play';
      mountWindow();
    }
    render();
    window.scrollTo(0, 0);
    $('#gamesPlayTitle').focus({ preventScroll: true });
  }

  function showMap() {
    leaveWindow();
    view = 'map';
    render();
    window.scrollTo(0, 0);
    const todays = section().querySelector('.gstop[aria-current="step"]');
    (todays || $('#gamesWeekBody [data-games-play]') || $('#gamesToggle')).focus({ preventScroll: true });
  }

  // The progress page (the rail's "Your progress"), or the same page scrolled to its milestones (the
  // rail's "Milestones"). A playing round is left first, as "See the map" leaves it.
  function showProgress({ milestones = false } = {}) {
    leaveWindow();
    view = 'progress';
    render();
    const target = milestones ? $('#gamesMilestones') : null;
    if (target) {
      target.scrollIntoView({ behavior: reducedMotion() ? 'auto' : 'smooth', block: 'start' });
      target.focus({ preventScroll: true });
    } else {
      window.scrollTo(0, 0);
      $('#gamesProgressTitle').focus({ preventScroll: true });
    }
  }

  // The look switch: the choice is kept for next time and the page redrawn in place.
  function pickLook(l) {
    const next = lookOf(l);
    if (next === look) return;
    look = next;
    keepLook(look);
    render();
    const btn = section().querySelector(`[data-look="${look}"]`);
    if (btn) btn.focus({ preventScroll: true });
  }

  function pickSlot(s) {
    if (s !== 'day' && s !== 'long') return;
    if (s === slot) return;
    if (playing()) return toast('Finish this round first, or give it up: the switch waits while a round is playing.');
    slot = s;
    if (view === 'play') mountWindow();
    render();
    const btn = section().querySelector(`[data-slot="${s}"]`);
    if (btn) btn.focus({ preventScroll: true });
  }

  function onStop(day) {
    const s = stops().find((x) => x.day === day);
    if (!s) return;
    if (s.state === 'today' || s.state === 'today-solved') showPlay();
    else toast(stopToast(s));
  }

  section().addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b || !section().contains(b)) return;
    if (b.dataset.stop) onStop(b.dataset.stop);
    else if (b.dataset.slot) pickSlot(b.dataset.slot);
    else if (b.dataset.look) pickLook(b.dataset.look);
    else if (b.dataset.rank || b.dataset.badge) toast(b.getAttribute('aria-label') || ''); // a ladder stop or a badge pin says what it is
    else if (b.hasAttribute('data-games-play')) showPlay();
    else if (b.id === 'gamesToggle') view === 'map' ? showPlay() : showMap();
    else if (b.dataset.gamesGo === 'progress') showProgress();
    else if (b.dataset.gamesGo === 'milestones') showProgress({ milestones: true });
    else if (b.dataset.gamesGo === 'today') {
      if (view === 'map') showPlay();
      else if (view === 'progress') showMap();
      else {
        $('#gamesPlayTitle').scrollIntoView({ behavior: reducedMotion() ? 'auto' : 'smooth', block: 'start' });
        $('#gamesPlayTitle').focus({ preventScroll: true });
      }
    }
  });

  /* ---------- the page's life ---------- */

  /**
   * The page opens (the hash turned to #games): the map, drawn from what is in memory, then the
   * first load (today's game and the progress), or a refresh when it has loaded before.
   */
  async function open() {
    view = 'map';
    render();
    if (loaded) return refresh();
    await load();
    if (showing()) render();
  }

  /** The page closes (another hash): the window is left (a stuck round records), the map is next time's first view. */
  function close() {
    leaveWindow();
    view = 'map';
  }

  /**
   * Opening the page again, or the tab coming back while it is open: fetch today's game again (a new
   * day, or a late file turning live) and the progress when nothing is waiting to be saved, then
   * redraw. A playing round is left exactly as it is.
   */
  async function refresh() {
    if (!loaded || !isReady()) return;
    await Promise.all([loadToday(), freshProgress()]);
    if (showing()) render();
  }

  /**
   * The tab came back into view or focus, or the room opened, while this page is hidden (app.js's
   * catch-up round): fetch today's game again (a new day, or a late file turning live) and reload
   * the progress when nothing is waiting to be saved, so the chessboard in the room shows the day's
   * state (signals); redraw if either changed. Returns whether anything changed.
   */
  async function sync() {
    if (!loaded || !isReady()) return false;
    const before = JSON.stringify([today, P]);
    await Promise.all([loadToday(), freshProgress()]);
    const changed = JSON.stringify([today, P]) !== before;
    if (changed && showing()) render();
    return changed;
  }

  // Today's date as the server answered it (the day the game is for), or Toronto's now before it has.
  const todayDate = () => (isObj(today) && isCalendarDate(today.date) ? today.date : torontoDate(now()));

  return {
    load,
    open,
    close,
    refresh,
    sync,
    render,
    /**
     * For the chessboard in the room (G-7): { loaded, game, weekend, day, long }, read by boardWords
     * (board-lib.js, which says what each means). `loaded` once the first load has finished with
     * today's answer and the progress both in (until then, or while either has never worked, the board
     * is quiet: a progress that couldn't be read, progressFailed until a later read works, must not
     * turn into "today's game is waiting", since without her progress the house can't claim she hasn't
     * played); `game` when a game could be served; `day` and `long` are today's slot states from the progress
     * as loaded, this tab's own rounds included (slotState). Nothing from the day file but whether it
     * exists reaches the room.
     */
    signals: () => ({
      loaded: loaded && isObj(today) && !progressFailed,
      game: isObj(today) && isObj(today.today),
      weekend: weekend(),
      day: slotState(history(), todayDate(), 'day'),
      long: slotState(history(), todayDate(), 'long'),
    }),
    /** Sends what is waiting now (the tab is being left). */
    flush: () => store.flush(),
    /** The last reload of the progress was skipped or dropped because of a change here. */
    missed: () => store.missed,
    /** Resolves once the progress has nothing waiting to be saved. */
    whenIdle: () => store.whenIdle(),
  };
}
