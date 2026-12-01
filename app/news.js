// The News desk page (#news): today's edition from GET /api/news, a breaking banner from
// GET /api/breaking, and Snow's reads, dismissals and shelf in GET/PUT /api/news/state.
// The logic is in news-lib.js and the markup in news-html.js (both pure, both tested); this file
// fetches, keeps the state and wires the buttons. Agent text is set with textContent or through
// news-html.js, which escapes it.
// XP and the streak stay in Product Feed's state: reading a story calls app.js's award().
//
// Snow keeps The Desk open in more than one place (the Claude app's pane and a browser), and each
// save sends the whole state. So: the server merges every save into the file as it is now (the
// union of `awarded` and `dismissed`: server/state-store.js); opening #news, and the tab coming
// back into view or focus (app.js's catch-up round: refresh, or sync on the Product Feed), reload
// both states when nothing is waiting to be saved; and before paying for a read, the server's
// `awarded` is checked, so another tab's payment for the same story counts. Mark read clicks made
// while a check is out wait their turn.
//
// Friendly states (N7): editionState in news-lib.js says whether the edition is today's, late, the
// sample, or couldn't be fetched, from the edition and the Toronto clock. The page then shows one
// calm line in the status panel; never a blank page or error text. "Late" and "can't reach" are only
// said after asking the server: every redraw keeps the last answered state, in neutral words, when
// only the clock has moved it on (news-lib's pageState), the tab coming back asks (app.js's round
// calls refresh outside the Product Feed), and while the desk is on screen it asks again at midnight
// and every 5 minutes from 5:30 to 6:30, counted from the last answer.
import { GET_TIMEOUT, createStateClient, newestAnswer, timeoutSignal } from './lib.js';
import {
  READ_XP, blankNewsState, breakingView, buildNewsView, dateLine, dismissBreaking, greeting, isBreakingToday,
  isBreakingVisible, keepEdition, looksLikeEdition, newsLine, newsSource, nextCheckAt, normalizeNewsState, pageState,
  readStory, seenRealEdition, singleFlight, tvSignals, tvSignalsWithoutState, editionAhead,
} from './news-lib.js';
import { breakingHtml, glanceHtml, shelfItemHtml, statusHtml, topStoriesHtml } from './news-html.js';

const NEWS_URL = '/api/news';
const BREAKING_URL = '/api/breaking';
const STATE_URL = '/api/news/state';

/** A desk left on screen wakes at least this often to read the wall clock (a sleeping Mac holds timers back). */
const MAX_TIMER_WAIT = 10 * 60_000;
/** ...and waits at least this long, even for a check that is already due (one missed while the Mac slept). */
const MIN_TIMER_WAIT = 1000;
/** How long the status panel waits, the first time the page shows it, so the region is in the accessibility tree before its words appear. */
export const STATUS_REVEAL_MS = 150;

const $ = (s) => document.querySelector(s);
const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

// A GET that hasn't answered in 10 s counts as failed (lib.js's GET_TIMEOUT), so a stuck one can't
// keep a catch-up round running.
const getResponse = async (url) => fetch(url, { cache: 'no-store', signal: timeoutSignal(GET_TIMEOUT) });
async function getJson(url) {
  const r = await getResponse(url);
  if (!r.ok) throw new Error(`GET ${url} answered ${r.status}`);
  return r.json();
}

/**
 * @param {{
 *   award: (xp: number, msg: string) => void,  app.js's award(): XP, the streak's day, badges, the toast
 *   toast: (msg: string, actLabel?: string, act?: () => void) => void,
 *   isReady: () => boolean,     everything (both desks' state, both editions) has loaded
 *   canAward: () => boolean,    Product Feed's state, where XP lives, can be saved
 *   reloadXpState: () => Promise<void>,  reload Product Feed's state (XP) if nothing is waiting to be saved
 *   roomShown: () => boolean,   the room is on screen (its TV and desk list show the News state)
 *   onChecked: () => void,      a timed check (midnight, 5:30 to 6:30) has asked the server: redraw the room
 * }} options
 */
export function createNewsPage({ award, toast, isReady, canAward, reloadXpState = async () => {}, roomShown = () => false, onChecked = () => {} }) {
  let news = null; // the edition, or null when it couldn't be loaded
  let source = ''; // where the server took it from (X-Desk-News-Source): live, last-good, edition:<file> or sample
  let fetchFailed = false; // the last GET /api/news failed: network, an error status, junk or no answer in 10 s
  let answeredAt = null; // when the server last answered GET /api/news (or failed to): ms
  let breaking = null; // today's breaking story, or null
  let N = blankNewsState();
  let view = buildNewsView(null, N);
  const openItems = new Set(); // shelf items opened in this visit ("m0"); not saved
  let reads = Promise.resolve(); // Mark read clicks, one after another (each may wait on a server check)

  // Nothing that depends on the News state is drawn until isReady() (its first GET has finished),
  // and the store never saves if that GET failed.
  const store = createStateClient({
    url: STATE_URL,
    normalize: normalizeNewsState,
    empty: blankNewsState,
    getState: () => N,
    onSaveFail: () => toast("I couldn't save that just now. I'll keep it here and keep trying."),
    onTooLarge: () => toast("Your saved News reads have reached The Desk's 1 MB limit, so this change isn't saved."),
  });
  window.addEventListener('pagehide', () => store.flushOnExit());

  async function loadState() {
    const r = await store.load();
    N = r.state;
    if (!r.ok) toast("I couldn't open your saved News reads, so changes won't be saved for now. Try reloading in a bit.", 'Reload', () => location.reload());
  }
  // A failed fetch keeps what was already there (nothing, on the first load) and says so on the page;
  // the next ask tries again (opening #news, coming back to the tab, the timer). The error itself is
  // never shown. The sample never replaces a real edition this page has shown (keepEdition).
  // Two fetches can overlap (the tab coming back while #news or the room opens): each takes a number
  // (lib.js's newestAnswer), and an answer is used only if no newer fetch's answer has been used, so a
  // slow older answer can never bring back yesterday's edition or a breaking story that has gone.
  const editionAnswers = newestAnswer();
  const breakingAnswers = newestAnswer();
  async function loadEdition() {
    const take = editionAnswers.start();
    let answer = null;
    let from = '';
    try {
      const r = await getResponse(NEWS_URL);
      if (!r.ok) throw new Error(`GET ${NEWS_URL} answered ${r.status}`);
      const d = await r.json();
      if (!looksLikeEdition(d)) throw new Error(`GET ${NEWS_URL} answered something that isn't an edition`);
      answer = d;
      from = newsSource(r.headers.get('X-Desk-News-Source'));
    } catch {
      answer = null;
    }
    if (!take()) return; // a newer answer is already in
    answeredAt = Date.now();
    fetchFailed = !answer;
    if (answer && keepEdition(news, answer) === answer) {
      news = answer;
      source = from;
    }
  }
  async function loadBreaking() {
    const take = breakingAnswers.start();
    let d;
    try {
      d = await getJson(BREAKING_URL);
    } catch {
      return; // keep the breaking story we had (it hides itself after midnight: todaysBreaking)
    }
    if (take()) breaking = d && typeof d === 'object' && d.breaking && typeof d.breaking === 'object' ? d.breaking : null;
  }
  // One request out at a time: asking again while one is out waits for that one.
  const askServer = singleFlight(() => Promise.all([loadEdition(), loadBreaking()]));

  /** The first load: Snow's News state, the edition and the breaking story. */
  const load = () => Promise.all([loadState(), askServer()]);
  /**
   * Opening the page again (later in the day, or after using another tab), the tab coming back
   * outside the Product Feed (app.js's catch-up round), and the timer: fetch the edition and breaking
   * story again, and both states when nothing is waiting to be saved, then redraw. One at a time: a
   * call while one is out gets that one (with its options).
   * xp: false leaves Product Feed's state to the caller (app.js's catch-up reloads it itself).
   */
  const refresh = singleFlight(async ({ xp = true } = {}) => {
    if (!isReady()) return;
    const before = news?.edition;
    // reload hands over the fresh state only if nothing changed here while it was out (applyState).
    await Promise.all([freshState(), xp ? reloadXpState() : null, askServer()]);
    if (news?.edition !== before) openItems.clear(); // opened items are by position: a new edition starts closed
    if (!$('#news').hidden) render();
  });
  function applyState(fresh) {
    N = fresh;
  }
  // Snow's News state, fresh: reloaded, or, if the first load failed (the server was down as the page
  // opened), loaded now, so the TV and the page stop reading the edition against a blank state.
  const freshState = () => store.catchUp(applyState);
  /**
   * The tab came back while the Product Feed shows (app.js's catch-up round): reload the News state
   * when nothing is waiting to be saved, and redraw if it changed. The edition and breaking story are
   * left for when the room or #news opens (they ask then). Returns whether the News state changed.
   */
  async function sync() {
    if (!isReady()) return false;
    const before = JSON.stringify(N);
    await freshState();
    const changed = JSON.stringify(N) !== before;
    if (changed && !$('#news').hidden) render();
    return changed;
  }

  // While the desk or the room is on screen: ask again at midnight and every 5 minutes from 5:30 to 6:30
  // (Toronto), so a desk or a room left open picks up the new edition (the room's TV and desk list
  // redraw: onChecked). The next check is counted from the server's last answer, not from now: a check
  // missed while the Mac slept is still due when it wakes (a redraw doesn't push it to the next
  // midnight), and runs a second later. It wakes at least every 10 minutes to read the wall clock. It
  // stops when Snow leaves for another desk or the tab is hidden; drawing the desk or the room
  // (render, watch) or coming back to the tab (app.js's round, which asks the server itself) starts it over.
  let checkTimer = 0;
  const tabHidden = () => document.visibilityState === 'hidden';
  const watching = () => !$('#news').hidden || roomShown();
  function scheduleChecks() {
    clearTimeout(checkTimer);
    checkTimer = 0;
    if (!watching() || tabHidden()) return;
    const now = Date.now();
    const due = nextCheckAt(answeredAt ?? now);
    checkTimer = setTimeout(() => {
      checkTimer = 0;
      if (!watching() || tabHidden()) return;
      if (Date.now() >= due) refresh().catch(() => {}).finally(() => { onChecked(); scheduleChecks(); });
      else scheduleChecks();
    }, Math.max(MIN_TIMER_WAIT, Math.min(due - now, MAX_TIMER_WAIT)));
  }

  /* ---------- drawing ---------- */

  // The story a button points at: "t0" is the first top story, "m3" the fourth on the shelf.
  function storyAt(ref) {
    const m = /^([tm])(\d)$/.exec(ref || '');
    return m ? (m[1] === 't' ? view.top : view.more)[Number(m[2])] || null : null;
  }

  // What the page says (fresh, early, late, stale, sample, unreachable, with its words): the state now,
  // or, if only the clock has moved it on since the server last answered, the last answered one in
  // neutral words until the server is asked (pageState). seenReal: Snow's saved state shows a real
  // edition, so a sample the server falls back to never says "first edition".
  const currentState = () => pageState({ news, fetchFailed, now: new Date(), answeredAt, seenReal: seenRealEdition(N) });
  // The edition's own state, whether or not the last fetch failed: a stale edition kept under the
  // "can't reach" panel is still stale for the room (no "3 new" for it). Held like the page's.
  const keptEditionState = () => pageState({ news, fetchFailed: false, now: new Date(), answeredAt, seenReal: seenRealEdition(N) });
  // The breaking story, while it is from today in Toronto (a page left open past midnight holds yesterday's).
  const todaysBreaking = () => (isBreakingToday(breaking, Date.now()) ? breaking : null);

  function renderCapsule(es) {
    $('#newsDate').textContent = dateLine(view, Date.now());
    $('#newsSample').hidden = !view.sample;
    const line = news ? newsLine(view, { today: es.today }) : 'No stories to show just now.';
    $('#newsLine').textContent = es.quiet ? `${line} ${es.quiet}` : line;
    // A full edition's note is a line under the capsule; with fewer than 3 stories it heads the stories instead (topStoriesHtml).
    const noteLine = view.note && !view.thin;
    $('#newsNote').hidden = !noteLine;
    $('#newsNote').textContent = noteLine ? `From the News desk: ${view.note}` : '';
    $('#newsProgress').hidden = !view.total;
    $('#newsProgressText').textContent = `${view.readCount} of ${view.total} read`;
    $('#newsProgressFill').style.width = view.total ? `${Math.round((view.readCount / view.total) * 100)}%` : '0';
  }

  // The status panel: late, stale, sample or can't reach. Empty (and out of the layout) otherwise.
  // It is a live region, so it is only written when its words change (clicks redraw the page and must
  // not read it out again). When the page has just come on screen, the panel is held hidden for a
  // moment (.nhold), so the region is in the accessibility tree before its words appear and they are
  // read out once per opening.
  let statusShown = null; // the HTML in the region
  let onScreen = false; // #news was on screen at the last full render
  let revealTimer = 0;
  new MutationObserver(() => { if ($('#news').hidden) onScreen = false; }).observe($('#news'), { attributes: true, attributeFilter: ['hidden'] });
  function renderStatus(es) {
    $('#news').dataset.state = es.state;
    $('#news').dataset.source = source; // our server's own word (newsSource), for tests and screenshots
    const box = $('#newsStatus');
    const html = statusHtml(es);
    const entering = !onScreen;
    if (html !== statusShown) {
      statusShown = html;
      box.innerHTML = html;
    }
    if (entering && html) {
      clearTimeout(revealTimer);
      box.classList.add('nhold');
      revealTimer = setTimeout(() => box.classList.remove('nhold'), STATUS_REVEAL_MS);
    }
  }

  function renderBreaking() {
    const box = $('#newsBreaking');
    const b = todaysBreaking();
    const show = isBreakingVisible(b, N);
    box.innerHTML = show ? breakingHtml(breakingView(b)) : '';
    box.hidden = !show;
  }

  // No edition at all (the first fetch failed): the status panel says so, and no empty heading shows.
  function renderStories(es) {
    $('#newsTop').hidden = !news;
    $('#newsTopTitle').textContent = es.label;
    $('#newsStories').innerHTML = news ? topStoriesHtml(view, { shelfOpen: N.shelfOpen }) : '';
  }

  function renderShelf(es) {
    const more = view.more;
    $('#newsShelf').hidden = !more.length;
    $('#newsMoreCount').textContent = `· ${more.length} more${es.today ? ' today' : ''}`;
    $('#newsMoreBtn').setAttribute('aria-expanded', String(N.shelfOpen));
    $('#newsMoreLabel').textContent = N.shelfOpen ? 'Close' : 'Open';
    $('#newsMoreList').hidden = !N.shelfOpen;
    $('#newsMoreList').innerHTML = more.map((s, i) => shelfItemHtml(s, i, openItems.has(`m${i}`))).join('');
  }

  function renderGlance(es) {
    $('#newsGlanceTitle').textContent = es.today ? 'Today at a glance' : 'At a glance';
    const g = glanceHtml(view.glance);
    $('#newsGlance').innerHTML = g.numbers;
    $('#newsRegions').innerHTML = g.regions;
    $('#newsKinds').innerHTML = g.kinds;
    $('#newsRegionsHint').hidden = !view.glance.regions.length;
  }

  // The greeting doesn't depend on Snow's state, so it shows straight away; the rest waits for isReady().
  // Redrawing replaces the buttons: the keyboard focus goes back to the same one.
  function render() {
    $('#newsGreeting').textContent = greeting(new Date());
    if (!isReady()) return;
    const active = document.activeElement;
    const again = active && $('#news').contains(active) ? sameControl(active) : '';
    view = buildNewsView(news, N);
    const es = currentState();
    renderCapsule(es);
    renderStatus(es);
    renderBreaking();
    renderStories(es);
    renderShelf(es);
    renderGlance(es);
    onScreen = !$('#news').hidden;
    if (again && !$('#news').contains(document.activeElement)) ($(again) || topTarget()).focus({ preventScroll: true });
    scheduleChecks();
  }

  // The same control after a redraw (they are replaced): a story's Mark read, a shelf item, or the
  // invitation to the shelf. Only our own values ("t0", "m3") make the selector.
  function sameControl(el) {
    const d = el.dataset || {};
    if (d.read && /^[tm]\d$/.test(d.read)) return `[data-read="${d.read}"]`;
    if (d.item && /^[tm]\d$/.test(d.item)) return `[data-item="${d.item}"]`;
    if (d.newsGo === 'shelf') return '[data-news-go="shelf"]';
    return '';
  }

  // Where "Top stories" on the rail and dismissing the banner take the focus: the top stories heading, or the
  // status panel when there is no edition to show.
  const topTarget = () => ($('#newsTop').hidden ? $('#newsStatus') : $('#newsTopTitle'));

  /* ---------- actions ---------- */

  // Clicks made while a pay check is out are queued, not dropped: each runs after the one before.
  function queueRead(ref) {
    reads = reads.then(() => markRead(ref)).catch(() => {});
    return reads;
  }

  async function markRead(ref) {
    const s = storyAt(ref);
    if (!s || !s.key) return;
    const { key } = s;
    const sample = view.sample;
    // Pay only for a real edition, and only when both states can be saved, so a story is never
    // paid twice after a reload. Before paying, readStory checks the server's copy (another tab may
    // have paid for it already) while the latest XP is picked up.
    const canPay = !sample && store.canSave && canAward();
    const wasRead = Object.hasOwn(N.read, key);
    const r = await readStory(() => N, key, { canPay, peek: () => store.peek(), also: reloadXpState });
    // The server merges reads by item: a read is an addition, an un-mark a removal it passes on to every
    // tab. Listed only when something changed.
    if (r.read !== wasRead) store[r.read ? 'added' : 'removed']('read', key);
    store.save();
    if (r.award) award(READ_XP, 'story read');
    else if (r.read && sample) toast('Sample story: marked read, no XP.');
    render();
  }

  function toggleShelf() {
    N.shelfOpen = !N.shelfOpen;
    store.save();
    render();
  }

  function toggleItem(ref) {
    if (!storyAt(ref)) return;
    if (openItems.has(ref)) openItems.delete(ref);
    else openItems.add(ref);
    render();
  }

  function dismiss() {
    const b = todaysBreaking();
    if (b && dismissBreaking(N, b.at)) store.save();
    render();
    topTarget().focus({ preventScroll: true });
  }

  // An edition with no top stories invites Snow to the shelf: open it if it's closed, then go there.
  function goToShelf() {
    if (!N.shelfOpen) toggleShelf();
    $('#newsMoreBtn').scrollIntoView({ behavior: reducedMotion() ? 'auto' : 'smooth', block: 'center' });
    $('#newsMoreBtn').focus({ preventScroll: true });
  }

  $('#news').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b || !isReady()) return;
    if (b.dataset.read) queueRead(b.dataset.read);
    else if (b.dataset.item) toggleItem(b.dataset.item);
    else if (b.id === 'newsMoreBtn') toggleShelf();
    else if (b.id === 'newsDismiss') dismiss();
    else if (b.dataset.newsGo === 'shelf') goToShelf();
    else if (b.dataset.newsGo === 'top') {
      topTarget().scrollIntoView({ behavior: reducedMotion() ? 'auto' : 'smooth', block: 'start' });
      topTarget().focus({ preventScroll: true });
    }
  });

  return {
    load,
    refresh,
    sync,
    /** Sends what is waiting now (the tab is being left). */
    flush: () => store.flush(),
    render,
    /**
     * For the TV in the room (N5): { unread, total, breaking, sample, loaded, stale, ahead, stateMissing }
     * from the edition, breaking story and News state. Until Snow's News state has loaded (or when it
     * couldn't), no story counts as unread, so a page that opened while the server was down never shows
     * stories she has read as new; whether an edition loaded and a known breaking story still count, as the
     * page shows them (tvSignalsWithoutState). A breaking story counts only on its own Toronto day
     * (todaysBreaking), like the banner. stale: the edition is older than yesterday, by its own date, even
     * when the last fetch failed (N7); ahead: dated more than a day ahead instead.
     */
    signals: () => {
      if (!store.canSave) return tvSignalsWithoutState(news, todaysBreaking());
      const kept = keptEditionState();
      return tvSignals(news, todaysBreaking(), N, { stale: kept.state === 'stale', ahead: editionAhead(news, Date.now()) });
    },
    /** The room has been drawn: keep the midnight and 5:30 to 6:30 checks going while it is on screen. */
    watch: () => scheduleChecks(),
    /** The last reload of the News state was skipped or dropped because of a change here. */
    missed: () => store.missed,
    /** Resolves once the News state has nothing waiting to be saved. */
    whenIdle: () => store.whenIdle(),
  };
}
