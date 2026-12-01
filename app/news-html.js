// The News page's markup, as pure functions of news-lib.js's view model: no DOM, so the tests can
// feed them hostile editions. Every value from the agent goes through esc(). Attributes only ever
// hold our own values: list positions ("t0", "m3"), ids built from them, region keys from the fixed
// list in news-lib.js, numbers we computed, and links that passed safeUrl (escaped as well).
import { esc } from './lib.js';

// Inline stroke icons, as in app.js. Static markup, never agent text.
const icon = (paths) => `<svg class="ic" viewBox="0 0 24 24" aria-hidden="true" focusable="false">${paths}</svg>`;
export const ICON = {
  check: icon('<path d="M5 12.5l4.5 4.5L19 7.5"/>'),
  close: icon('<path d="M6 6l12 12M18 6L6 18"/>'),
  chevron: icon('<path d="M7 10l5 5 5-5"/>'),
};

const NEW_TAB = '<span class="sr"> (opens in a new tab)</span>';
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const num = (n) => (Number.isFinite(n) ? String(n) : '0');
// A region key from news-lib's fixed list, for a class name; anything else is "other".
const regionClass = (r) => `region-${/^(us|china|eu|global|other)$/.test(r) ? r : 'other'}`;

/** A link for each source (its name as the text, never the link) or, when the link isn't safe, the name as plain text. */
export function sourceLinksHtml(sources) {
  return sources
    .map((src) => (src.url
      ? `<li><a href="${esc(src.url)}" target="_blank" rel="noopener noreferrer">${esc(src.name)}${NEW_TAB}</a></li>`
      : `<li><span class="nsrc-plain">${esc(src.name)}</span></li>`))
    .join('');
}

// ref: "t0" for the first top story, "m3" for the fourth on the shelf. titleId: the id of its headline.
function readButton(s, ref, titleId) {
  if (!s.key) return '';
  return `<button type="button" class="ab nread ${s.read ? 'on' : ''}" data-read="${ref}" aria-pressed="${s.read ? 'true' : 'false'}" aria-describedby="${titleId}">${s.read ? `${ICON.check}Read` : 'Mark read'}</button>`;
}

// Summary, why, skeptic (each only when there), sources and the read toggle: the body of a top card and of an opened shelf item.
function storyBody(s, ref, titleId) {
  const box = (cls, label, body) => (body ? `<div class="${cls}"><p class="lbl">${label}</p><p>${esc(body)}</p></div>` : '');
  const sources = s.sources.length
    ? `<span class="nsrclbl" id="${titleId}-src">Sources</span><ul class="nsrcs" aria-labelledby="${titleId}-src">${sourceLinksHtml(s.sources)}</ul>`
    : '';
  // A story assembled by code has no analysis yet: no summary, no boxes, not even their empty wrapper.
  const boxes = box('nwhy', 'Why it matters', s.why) + box('nskeptic', 'The skeptic’s view', s.skeptic);
  return `${s.summary ? `<p class="nsum">${esc(s.summary)}</p>` : ''}
    ${boxes ? `<div class="nboxes">${boxes}</div>` : ''}
    <div class="nrow">${sources}${readButton(s, ref, titleId)}</div>`;
}

/** A top story's card. i: its place in view.top. */
export function storyCardHtml(s, i) {
  const ref = `t${Number(i)}`;
  const titleId = `ns-${ref}`;
  return `<article class="nstory frost ${s.read ? 'read' : ''}" aria-labelledby="${titleId}">
    <div class="nmeta">
      <span class="nrank"><span class="sr">Story </span>${num(s.position)}</span>
      <span class="ntag ${regionClass(s.region)}">${esc(s.regionLabel)}</span>
      ${s.kindLabel ? `<span class="ntag">${esc(s.kindLabel)}</span>` : ''}
      <span class="nmins">${num(s.minutes)} min read</span>
    </div>
    <h3 id="${titleId}">${esc(s.headline)}</h3>
    ${storyBody(s, ref, titleId)}
  </article>`;
}

/** A story on the "More stories" shelf: region, headline, kind and number of sources; opens to the full story. */
export function shelfItemHtml(s, i, open) {
  const ref = `m${Number(i)}`;
  const titleId = `ns-${ref}`;
  const meta = [s.kindLabel, plural(s.sources.length, 'source', 'sources'), s.read ? 'Read' : ''].filter(Boolean).map(esc).join(' · ');
  return `<li class="nitem frost ${s.read ? 'read' : ''}">
    <h3><button type="button" class="nitembtn" data-item="${ref}" aria-expanded="${open ? 'true' : 'false'}" aria-controls="${titleId}-body">
      <span class="ntag ${regionClass(s.region)}">${esc(s.regionLabel)}</span>
      <span class="nitemtitle" id="${titleId}">${esc(s.headline)}</span>
      <span class="nitemmeta">${meta}</span>${ICON.chevron}
    </button></h3>
    <div class="nitembody" id="${titleId}-body"${open ? '' : ' hidden'}>${storyBody(s, ref, titleId)}</div>
  </li>`;
}

/** The inside of the breaking banner, from news-lib's breakingView: time, headline, its first source, dismiss. */
export function breakingHtml(b) {
  const src = b.source;
  const read = !src ? ''
    : src.url ? `<a href="${esc(src.url)}" target="_blank" rel="noopener noreferrer">Read<span class="sr"> at ${esc(src.name)} (opens in a new tab)</span></a>`
      : `<span class="nbsrc">${esc(src.name)}</span>`;
  const time = b.time ? ` · <time datetime="${esc(b.at)}">${esc(b.time)}</time>` : '';
  return `<h2 class="nblabel" id="newsBreakingLabel">Breaking${time}</h2>
    <p class="nbhead">${esc(b.headline)}</p>${read}
    <button type="button" class="nbx" id="newsDismiss" aria-label="Dismiss breaking news">${ICON.close}</button>`;
}

/** The glance tiles' insides: three numbers (stories, sources, regions), the regions with bars, the kinds with counts. */
export function glanceHtml(g) {
  const none = '<li class="nnone">No stories yet</li>';
  const stat = (n, one, many) => `<p><b>${num(n)}</b><span>${n === 1 ? one : many}</span></p>`;
  return {
    numbers: stat(g.stories, 'story', 'stories') + stat(g.sources, 'source', 'sources') + stat(g.regions.length, 'region', 'regions'),
    regions: g.regions.length
      ? g.regions.map((r) => `<li><span class="nrname">${esc(r.label)}</span><span class="nrcount">${num(r.count)}</span><span class="nbar" aria-hidden="true"><span class="${regionClass(r.region)}" style="width:${num(Math.round(Math.min(1, Math.max(0, r.share)) * 100))}%"></span></span></li>`).join('')
      : none,
    kinds: g.kinds.length ? g.kinds.map((k) => `<li class="pill">${esc(k.label)} · ${num(k.count)}</li>`).join('') : none,
  };
}

/* ---------- friendly states (N7) ---------- */

// The status panel's icons, one per kind of state (static markup). Late and stale: the newsroom
// from the approved design; sample: a page of stories; can't reach: a signal.
const stateIcon = (paths) => `<svg class="nstateic" viewBox="0 0 32 32" aria-hidden="true" focusable="false">${paths}</svg>`;
const STATE_ICON = {
  late: stateIcon('<path d="M6 26h20M9 26V12h14v14M12 12V7h8v5"/>'),
  sample: stateIcon('<path d="M8 5h11l5 5v17H8z"/><path d="M12 15h8M12 19h8M12 23h5"/>'),
  unreachable: stateIcon('<path d="M5 13a16 16 0 0 1 22 0M9 17.5a10 10 0 0 1 14 0M13 22a4 4 0 0 1 6 0"/><path d="M16 26.5v.01"/>'),
};

/**
 * The status panel's inside, from news-lib's editionState: a calm line in the newsroom voice, its
 * first sentence in bold. '' when the edition needs no word (fresh or early). Our own copy, escaped anyway.
 */
export function statusHtml(es) {
  if (!es || !es.status) return '';
  const icon = STATE_ICON[es.state] || STATE_ICON.late;
  return `<div class="nstate frost">${icon}<p><strong>${esc(es.status.lead)}</strong> ${esc(es.status.text)}</p></div>`;
}

/** The News desk's note in its own small frost panel: "From the News desk: …". '' for no note. */
export function deskNoteHtml(note) {
  return note ? `<p class="ndesknote frost"><strong>From the News desk:</strong> ${esc(note)}</p>` : '';
}

/**
 * No top stories: one friendly panel, never empty cards. It shows the desk's note (the contract asks
 * for one) and, when the shelf has stories, a button to open it ("Go to" once it's open).
 */
export function noStoriesHtml({ note = '', more = 0, shelfOpen = false } = {}) {
  const said = note
    ? `<p><strong>From the News desk:</strong> ${esc(note)}</p>`
    : '<p><strong>No top stories in this edition.</strong> The News desk sent it without any.</p>';
  const count = Number.isInteger(more) && more > 0 ? more : 0;
  const shelf = count
    ? `<div class="nemptymore"><p>${count === 1 ? 'There’s 1 more story' : `There are ${count} more stories`} on the shelf.</p><button type="button" class="ab nshelfgo" data-news-go="shelf">${shelfOpen ? 'Go to' : 'Open'} More stories</button></div>`
    : '';
  return `<div class="empty-state frost nempty">${said}${shelf}</div>`;
}

/**
 * The top stories column: the cards, with the desk's note above them when it sent fewer than 3, or
 * the no-stories panel when it sent none. view: buildNewsView's; shelfOpen: Snow's shelf is open.
 */
export function topStoriesHtml(view, { shelfOpen = false } = {}) {
  if (!view.top.length) return noStoriesHtml({ note: view.note, more: view.more.length, shelfOpen });
  return (view.thin ? deskNoteHtml(view.note) : '') + view.top.map(storyCardHtml).join('');
}
