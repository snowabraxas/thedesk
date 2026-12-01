// The Games desk's routes, answered from under deskHome/desks/games:
//   GET /api/games/today       { date, weekday, today, long, sources }: today's game (games-today.js). today.json when it is valid and
//                              dated today, else a spare from bank/ (or the repo's samples) marked spare: true; today-long.json the same
//                              way on Saturday and Sunday, else long is null. X-Desk-Games-Source names the today slot's source.
//   GET /api/games/progress    { desk, history, summary, ladder, badge_catalog }: Snow's rounds, with rank, XP, levels, streak, bests and badges
//                              computed fresh for today (games-progress.js), plus the rank ladder ([{ number, name, xp }]) and the badge
//                              catalogue ([{ id, name, description }]), so the page names ranks and badges from one place; neither is in the file
//   PUT /api/games/progress    { history: { "<date>/<slot>/<round>": {...} } }, merged by key into progress.json; answers { ok: true, summary }
// index.js hands in its http helpers (sendJson, readBody, isJsonType, BodyTooLargeError), so this file
// never imports index.js. Any other /api/games/* path answers 404 in JSON.
import { torontoDate } from './news.js';
import { MAX_PROGRESS_BYTES, badgeCatalog, checkProgressPut, createProgressStore, ladder, summarize } from './games-progress.js';
import { createTodayLoader } from './games-today.js';
import { CorruptStateError, StateTooLargeError } from './state-store.js';

/**
 * @param {string} deskHome
 * @param {{ log?: { error: Function, info?: Function }, now?: () => number, fsp?: typeof import('node:fs').promises, samplesDir?: string }} [options]
 *   now picks the moment that counts as "today"; fsp lets tests make a write fail part way; samplesDir
 *   is the repo's sample bank, the last fallback for the today route (tests point it elsewhere).
 * @returns {{ handle: (req, res, pathname: string, http: object) => Promise<void>, settled: () => Promise<void>, progress: object }}
 *   handle takes index.js's { sendJson, readBody, isJsonType, BodyTooLargeError }; settled resolves once every queued save is on disk.
 */
export function createGamesRoutes(deskHome, { log = console, now = Date.now, fsp, samplesDir } = {}) {
  const progress = createProgressStore(deskHome, { fsp, now, log });
  const games = createTodayLoader(deskHome, { log, now, fsp, samplesDir, progress });
  const today = () => torontoDate(now());

  async function getToday(res, http) {
    const answer = await games.load();
    return http.sendJson(res, 200, answer, { 'X-Desk-Games-Source': answer.sources.today });
  }

  // Leave the file alone so it can be recovered. The page sees the 500 and doesn't save over it.
  function unreadable(res, http, err) {
    const why = err instanceof CorruptStateError ? err.message : `can't read ${progress.filePath} (${err.code || err.message})`;
    log.error(`The Desk: ${why}. Saving is paused until it's fixed.`);
    return http.sendJson(res, 500, { error: "Your Games progress couldn't be read, so it was left untouched." });
  }

  async function getProgress(res, http) {
    let saved;
    try {
      saved = await progress.read();
    } catch (err) {
      return unreadable(res, http, err);
    }
    return http.sendJson(res, 200, { ...saved, summary: summarize(saved.history, { today: today(), now }), ladder: ladder(), badge_catalog: badgeCatalog() });
  }

  async function putProgress(req, res, http) {
    if (!http.isJsonType(req.headers['content-type'])) {
      return http.sendJson(res, 415, { error: 'Send the progress as application/json.' });
    }
    // No "Connection: close" here: Node reads and drops the rest of the body after we answer,
    // so the client gets the 413 instead of a connection reset mid-upload.
    const tooLarge = () => http.sendJson(res, 413, { error: `The progress is over ${MAX_PROGRESS_BYTES} bytes.` });
    if (Number(req.headers['content-length']) > MAX_PROGRESS_BYTES) return tooLarge();
    let text;
    try {
      text = await http.readBody(req, MAX_PROGRESS_BYTES);
    } catch (err) {
      if (err instanceof http.BodyTooLargeError) return tooLarge();
      throw err;
    }
    let value;
    try {
      value = JSON.parse(text);
    } catch {
      return http.sendJson(res, 400, { error: 'The progress is not valid JSON.' });
    }
    const check = checkProgressPut(value);
    if (!check.ok) return http.sendJson(res, 400, { error: check.error });
    let summary;
    try {
      summary = await progress.write(value);
    } catch (err) {
      if (err instanceof StateTooLargeError) return tooLarge();
      // Each save is merged into the file as it is now, so a file that can't be read isn't saved over.
      if (err instanceof CorruptStateError) return unreadable(res, http, err);
      log.error(`The Desk: couldn't save ${progress.filePath} (${err.code || err.message}). The previous progress is untouched.`);
      return http.sendJson(res, 500, { error: "Couldn't save just now. The previous progress is untouched." });
    }
    return http.sendJson(res, 200, { ok: true, summary });
  }

  async function handle(req, res, pathname, http) {
    const isRead = req.method === 'GET' || req.method === 'HEAD';
    if (pathname === '/api/games/today') {
      if (isRead) return getToday(res, http);
      return http.sendJson(res, 405, { error: 'Method not allowed' }, { Allow: 'GET, HEAD' });
    }
    if (pathname === '/api/games/progress') {
      if (isRead) return getProgress(res, http);
      if (req.method === 'PUT') return putProgress(req, res, http);
      return http.sendJson(res, 405, { error: 'Method not allowed' }, { Allow: 'GET, HEAD, PUT' });
    }
    return http.sendJson(res, 404, { error: 'Not found' });
  }

  return { handle, settled: () => progress.settled(), progress };
}
