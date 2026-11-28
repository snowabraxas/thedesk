// The Games desk's routes, answered from under deskHome/desks/games:
//   GET /api/games/progress    { desk, history, summary }: Snow's rounds, with rank, XP, levels, streak, bests and badges computed fresh for today (games-progress.js)
//   PUT /api/games/progress    { history: { "<date>/<slot>/<round>": {...} } }, merged by key into progress.json; answers { ok: true, summary }
//   GET /api/games/today       today's game with the spare bank: comes in the second pass of G-3
// index.js hands in its http helpers (sendJson, readBody, isJsonType, BodyTooLargeError), so this file
// never imports index.js. Any other /api/games/* path answers 404 in JSON.
import { torontoDate } from './news.js';
import { MAX_PROGRESS_BYTES, checkProgressPut, createProgressStore, summarize } from './games-progress.js';
import { CorruptStateError, StateTooLargeError } from './state-store.js';

/**
 * @param {string} deskHome
 * @param {{ log?: { error: Function }, now?: () => number, fsp?: typeof import('node:fs').promises }} [options]
 *   now picks the moment that counts as "today"; fsp lets tests make a write fail part way.
 * @returns {{ handle: (req, res, pathname: string, http: object) => Promise<void>, settled: () => Promise<void>, progress: object }}
 *   handle takes index.js's { sendJson, readBody, isJsonType, BodyTooLargeError }; settled resolves once every queued save is on disk.
 */
export function createGamesRoutes(deskHome, { log = console, now = Date.now, fsp } = {}) {
  const progress = createProgressStore(deskHome, { fsp, now, log });
  const today = () => torontoDate(now());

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
    return http.sendJson(res, 200, { ...saved, summary: summarize(saved.history, { today: today(), now }) });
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
    if (pathname === '/api/games/progress') {
      if (req.method === 'GET' || req.method === 'HEAD') return getProgress(res, http);
      if (req.method === 'PUT') return putProgress(req, res, http);
      return http.sendJson(res, 405, { error: 'Method not allowed' }, { Allow: 'GET, HEAD, PUT' });
    }
    return http.sendJson(res, 404, { error: 'Not found' });
  }

  return { handle, settled: () => progress.settled(), progress };
}
