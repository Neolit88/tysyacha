// The link contains a read key and the writer's public verification key.
// The relay sees an opaque address and one signed, encrypted snapshot.
const curve = { name: 'ECDSA', namedCurve: 'P-256' };
const signature = { name: 'ECDSA', hash: 'SHA-256' };
const toText = bytes => btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
const toBytes = text => Uint8Array.from(atob(text.replaceAll('-', '+').replaceAll('_', '/')), c => c.charCodeAt(0));
const encoder = new TextEncoder();
const decoder = new TextDecoder();
export const STALE_MS = 150_000;
const LIMIT = 2000;
const PACKET_LIMIT = 1400; // Reserve space for the envelope and Base64.

// Only known event codes and their numeric arguments cross the spectator link.
// The labels are rendered on the viewer, never copied from journal notes.
const eventArguments = {
  miss: 3, rospis: 1, adjust: 1, entry: 1, turn: 2, wait: 2, win: 2, fall: 3,
  zero: 2, fine: 2, editOff: 2, short: 2, clear: 1, roundZero: 1,
};
const barrelEvents = new Set(['entry', 'turn', 'wait', 'win', 'fall', 'zero', 'fine', 'editOff']);
const int = x => Number.isSafeInteger(x) && x >= 0;
function isScoreEvent(event) {
  if (!Array.isArray(event)) return false;
  const [code, ...values] = event;
  return typeof code === 'string' && Object.hasOwn(eventArguments, code)
    && values.length === eventArguments[code] && values.every(Number.isFinite)
    && (!barrelEvents.has(code) || (int(values[0]) && (code === 'entry' || int(values[1]))));
}

async function channel(raw, usages) {
  const id = await crypto.subtle.digest('SHA-256', raw);
  const key = await crypto.subtle.importKey('raw', raw.slice(0, 32), 'AES-GCM', false, usages);
  return { url: 'https://kv.valkeyrie.com/ts1-' + toText(new Uint8Array(id)), key };
}

// Explicit allowlist. No game IDs, notes, timestamps from the journal, or other games.
export function snapshot(game, state) {
  const { target, barrelAttempts, boltsEnabled, boltEvery, boltPenalty } = game.rules;
  const { scores, bolts, barrels, barrelNumbers, roundCount, winners, dealer } = state;
  return {
    players: game.players, rules: { target, barrelAttempts, boltsEnabled, boltEvery, boltPenalty },
    scores, bolts, barrels, roundCount, winners, dealer,
    ...(barrelNumbers && { barrelNumbers }),
    rows: state.rows.slice(-4).map(row => {
      const { type, contractor, bid, dealer, taken, aces } = row.round;
      const round = type === 'adjust' ? { type } : { type, contractor, bid, dealer };
      if (type === 'play' && typeof taken === 'boolean') round.taken = taken;
      if (type === 'play' && int(aces) && aces < game.players.length) round.aces = aces;
      return {
        round,
        deltas: row.deltas, scores: row.scores, resets: row.resets, boltEvents: row.boltEvents,
        ...(row.events && { events: row.events.map(events => events.filter(isScoreEvent)) }),
      };
    }),
  };
}

async function exchange(url, body, keepalive = false) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);
  try {
    const response = await fetch(url, {
      method: body === undefined ? 'GET' : 'POST',
      referrerPolicy: 'no-referrer', credentials: 'omit', cache: 'no-store', redirect: 'error',
      signal: controller.signal, body, keepalive,
    });
    if (response.status === 404 && body === undefined) return null;
    if (!response.ok) throw new Error('Сервис показа сейчас недоступен.');
    if (Number(response.headers.get('content-length')) > LIMIT) throw new Error('Ошибка размера данных.');
    const text = await response.text();
    if (text.length > LIMIT || (body !== undefined && text !== body)) throw new Error('Ошибка передачи счёта.');
    return text;
  } finally { clearTimeout(timer); }
}

// Only this tab knows the invitation and the last reserved packet number.
// IndexedDB can keep a CryptoKey without ever exporting the signing key.
const SESSION = 'tysyacha-show-v1';
function withKeys(mode, action) {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(SESSION, 1);
    open.onupgradeneeded = () => open.result.createObjectStore('keys');
    open.onerror = open.onblocked = () => reject(new Error('Ключ показа недоступен.'));
    open.onsuccess = () => {
      const db = open.result;
      try {
        const tx = db.transaction('keys', mode);
        tx.onabort = () => reject(tx.error);
        const request = action(tx.objectStore('keys'));
        tx.oncomplete = () => resolve(request.result);
      } catch (error) { reject(error); }
      finally { db.close(); }
    };
  });
}

function forgetSession(session) {
  try {
    if (JSON.parse(sessionStorage.getItem(SESSION))?.fragment === session.fragment) sessionStorage.removeItem(SESSION);
  } catch { /* Storage is disabled. */ }
  void withKeys('readwrite', keys => keys.delete(session.id)).catch(() => {});
}

export async function createHost(gameId) {
  const pair = await crypto.subtle.generateKey(curve, false, ['sign', 'verify']);
  const pub = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
  const raw = new Uint8Array([...crypto.getRandomValues(new Uint8Array(32)), ...pub]);
  const fragment = 'v1.' + toText(raw);
  const destination = await channel(raw, ['encrypt']);
  let session;
  if (gameId) {
    const id = [Date.now(), destination.url];
    try {
      await withKeys('readwrite', keys => {
        // A closed tab cannot clean up its key. Prune old keys on the next start.
        keys.delete(IDBKeyRange.upperBound([Date.now() - 7 * 86400000]));
        return keys.put(pair.privateKey, id);
      });
      session = { id, gameId, fragment, sequence: 0 };
    } catch { /* Live sharing still works without persistent storage. */ }
  }
  return makeHost(destination, pair.privateKey, fragment, session);
}

export async function restoreHost(gameId) {
  let saved;
  try {
    saved = sessionStorage.getItem(SESSION);
    if (!saved) return null;
    // A newly opened tab can inherit a copy of its opener's sessionStorage.
    if (globalThis.performance?.getEntriesByType?.('navigation')[0]?.type === 'navigate') {
      sessionStorage.removeItem(SESSION);
      return null;
    }
    const session = JSON.parse(saved);
    if (!gameId || session.gameId !== gameId) {
      forgetSession(session);
      return null;
    }
    if (!int(session.sequence) || !Array.isArray(session.id) || !int(session.id[0])) throw new Error();
    const destination = await channel(parseFragment(session.fragment), ['encrypt']);
    if (session.id[1] !== destination.url) throw new Error();
    const privateKey = await withKeys('readonly', keys => keys.get(session.id));
    if (!privateKey || privateKey.type !== 'private' || privateKey.extractable) throw new Error();
    if (sessionStorage.getItem(SESSION) !== saved) return null;
    return makeHost(destination, privateKey, session.fragment, session);
  } catch {
    if (!saved) return null;
    try { if (sessionStorage.getItem(SESSION) === saved) sessionStorage.removeItem(SESSION); } catch {}
    throw new Error('Не удалось восстановить показ. Включите его заново и отправьте новую ссылку.');
  }
}

function makeHost({ key, url }, privateKey, fragment, session) {
  let sequence = session?.sequence ?? 0;
  let closed = false;

  function forget() {
    if (session) forgetSession(session);
    session = null;
  }

  async function send(board) {
    if (closed) throw new Error('Показ завершён.');
    if (board === null) { closed = true; forget(); }
    const packet = { sequence: ++sequence, sent: Date.now(), board };
    if (session) {
      // Reserve before any await, even if a reload interrupts an in-flight POST.
      session.sequence = sequence;
      try { sessionStorage.setItem(SESSION, JSON.stringify(session)); }
      catch { forget(); }
    }
    let bytes = encoder.encode(JSON.stringify(packet));
    // Keep the latest rows that fit, even with long, multi-byte player names.
    while (bytes.length > PACKET_LIMIT && packet.board?.rows.length > 1) {
      packet.board = { ...packet.board, rows: packet.board.rows.slice(1) };
      bytes = encoder.encode(JSON.stringify(packet));
    }
    // Keep every reason in the final row, even if an unusually large row
    // leaves too little room for full names. Seat numbers disambiguate them.
    if (bytes.length > PACKET_LIMIT) {
      const players = board.players.map((name, i) => name.length <= 6 ? name : `${Array.from(name).slice(0, 5).join('')}… №${i + 1}`);
      packet.board = { ...packet.board, players };
      bytes = encoder.encode(JSON.stringify(packet));
    }
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const cipher = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, bytes);
    const sealed = new Uint8Array([...iv, ...new Uint8Array(cipher)]);
    const proof = await crypto.subtle.sign(signature, privateKey, sealed);
    const body = toText(new Uint8Array([...new Uint8Array(proof), ...sealed]));
    if (body.length > LIMIT) throw new Error('Слишком большой объём данных для показа.');
    await exchange(url, body, closed);
  }
  return { fragment, send, forget, get resumable() { return !!session; } };
}

function parseFragment(fragment) {
  if (!/^v1\.[A-Za-z0-9_-]{130}$/.test(fragment)) throw new Error('Проверьте ссылку.');
  const raw = toBytes(fragment.slice(3));
  if (toText(raw) !== fragment.slice(3)) throw new Error('Неполная ссылка.');
  return raw;
}

export async function createViewer(fragment) {
  const raw = parseFragment(fragment);
  const pub = await crypto.subtle.importKey('raw', raw.slice(32), curve, false, ['verify']);
  const { key, url } = await channel(raw, ['decrypt']);
  let latest = 0;
  let lastSent = 0;
  let previous;
  let ended = false;
  return async function read() {
    if (ended) return { ended: true };
    const text = await exchange(url);
    if (text === null) return { missing: true };
    if (text === previous) return Math.abs(Date.now() - lastSent) > STALE_MS ? { stale: true } : { unchanged: true };
    const bytes = toBytes(text);
    const sealed = bytes.slice(64);
    if (!await crypto.subtle.verify(signature, pub, bytes.slice(0, 64), sealed)) throw new Error('Неверная подпись.');
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: sealed.slice(0, 12) }, key, sealed.slice(12));
    const { sequence, sent, board } = JSON.parse(decoder.decode(plain));
    if (!Number.isSafeInteger(sequence) || !Number.isSafeInteger(sent) || sequence < latest) throw new Error('Устаревшие данные.');
    if (board === null) { ended = true; return { ended }; }
    if (Math.abs(Date.now() - sent) > STALE_MS) return { stale: true };
    if (!isBoard(board)) throw new Error('Не удалось прочитать счёт.');
    previous = text;
    lastSent = sent;
    latest = sequence;
    return { board, sent };
  };
}

function isBoard(data) {
  const n = data?.players?.length;
  const list = (a, test) => Array.isArray(a) && a.length === n && a.every(test);
  const index = x => int(x) && x < n;
  const indices = a => Array.isArray(a) && a.every(index);
  const events = a => Array.isArray(a) && a.length <= 5 && a.every(isScoreEvent);
  const rules = data?.rules;
  return [3, 4].includes(n) && list(data.players, x => typeof x === 'string' && x.length <= 24)
    && rules && int(rules.target) && rules.target > 0 && int(rules.boltEvery) && rules.boltEvery <= 20
    && typeof rules.boltsEnabled === 'boolean' && int(rules.boltPenalty) && int(rules.barrelAttempts)
    && list(data.scores, Number.isFinite) && list(data.bolts, int)
    && list(data.barrels, x => x === null || int(x.attempts))
    && (data.barrelNumbers === undefined || list(data.barrelNumbers, int))
    && int(data.roundCount) && indices(data.winners) && index(data.dealer)
    && Array.isArray(data.rows) && data.rows.length <= 4 && data.rows.every(r =>
      (r.round.type === 'adjust' || (['play', 'rospis'].includes(r.round.type) &&
        index(r.round.contractor) && index(r.round.dealer) && int(r.round.bid)))
      && (r.round.taken === undefined || (r.round.type === 'play' && typeof r.round.taken === 'boolean'))
      && (r.round.aces === undefined || (r.round.type === 'play' && index(r.round.aces) && (n !== 4 || r.round.aces !== r.round.dealer)))
      && list(r.deltas, Number.isFinite) && list(r.scores, Number.isFinite) && indices(r.resets)
      && (r.events === undefined || list(r.events, events))
      && list(r.boltEvents, e => e === null || (int(e.count) && (e.penalty === null || int(e.penalty)))));
}

// Serialize writes so that a slow response cannot normally undo a newer change.
// Coalesce edits while offline and send a fresh snapshot after reconnecting.
export function broadcast(host, onStatus) {
  let timer;
  let pending;
  let latest;
  let busy = false;
  let stopped = false;
  let paused = false;
  let retry = 3000;
  async function flush() {
    if (busy || pending === undefined) return;
    busy = true;
    clearTimeout(timer);
    const board = pending;
    pending = undefined;
    try {
      await host.send(board);
      retry = 3000;
      if (!stopped && !paused && pending === undefined) {
        onStatus('live');
        timer = setTimeout(resend, 55000);
      }
    } catch {
      if (!stopped && !paused) {
        onStatus('offline');
        timer = setTimeout(resend, retry);
        retry = Math.min(30000, retry * 2);
      }
    } finally {
      busy = false;
      if (pending !== undefined) void flush();
    }
  }
  function resend() {
    if (stopped || paused || !latest) return;
    pending = latest;
    void flush();
  }
  function update(board) {
    if (stopped) return;
    latest = board;
    onStatus('sending');
    resend();
  }
  function pause() {
    if (stopped) return;
    paused = true;
    clearTimeout(timer);
    pending = undefined;
  }
  function resume() {
    if (!paused || stopped) return;
    paused = false;
    resend();
  }
  function stop() {
    if (stopped) return;
    stopped = true;
    host.forget?.();
    clearTimeout(timer);
    latest = undefined;
    pending = null;
    void flush();
  }
  return { update, resend, pause, resume, stop };
}
