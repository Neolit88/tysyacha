import assert from 'node:assert/strict';
import test from 'node:test';
import { webcrypto } from 'node:crypto';
import { setImmediate as drain } from 'node:timers/promises';
import { createGame, deriveGame } from './engine.js';
import { renderLedger, renderPlayers } from './board.js';
import { broadcast, createHost, createViewer, restoreHost, snapshot, STALE_MS } from './live.js';

// Use real WebCrypto, including on Node versions without a global crypto.
globalThis.crypto ??= webcrypto;

function relay(t) {
  const requests = [];
  const packets = new Map();
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    requests.push({ url, ...options });
    if (options.method === 'POST') packets.set(url, options.body);
    else assert.equal(options.method, 'GET');
    return packets.has(url) ? new Response(packets.get(url)) : new Response(null, { status: 404 });
  });
  return { requests, packets };
}

const gameOfThree = () => createGame(['Артём', 'Лена', 'Дмитрий']);
const boardOf = game => snapshot(game, deriveGame(game));

// Model the tab and the separate IndexedDB structured-clone boundary.
function browserStorage(t) {
  const tab = new Map(), keys = new Map();
  const store = {
    put(value, id) { keys.set(JSON.stringify(id), structuredClone(value)); return {}; },
    get(id) { return { result: structuredClone(keys.get(JSON.stringify(id))) }; },
    delete(id) {
      if (id.before) {
        for (const key of keys.keys()) if (JSON.parse(key)[0] < id.before) keys.delete(key);
      } else keys.delete(JSON.stringify(id));
      return {};
    },
  };
  const globals = {
    sessionStorage: {
      getItem: key => tab.get(key) ?? null,
      setItem: (key, value) => tab.set(key, value),
      removeItem: key => tab.delete(key),
    },
    indexedDB: {
      open() {
        const request = { result: {
          close() {},
          transaction() {
            const tx = { objectStore: () => store };
            queueMicrotask(() => tx.oncomplete?.());
            return tx;
          },
        } };
        queueMicrotask(() => request.onsuccess());
        return request;
      },
    },
    IDBKeyRange: { upperBound: ([before]) => ({ before }) },
  };
  for (const [name, value] of Object.entries(globals)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, configurable: true });
    t.after(() => original ? Object.defineProperty(globalThis, name, original) : delete globalThis[name]);
  }
  return { tab, keys };
}

test('перезагрузки ведущего сохраняют ссылку и порядок снимков у двух открытых зрителей', async t => {
  const { requests, packets } = relay(t);
  const { tab, keys } = browserStorage(t);
  const game = gameOfThree();
  const host = await createHost(game.id);
  const viewers = await Promise.all([createViewer(host.fragment), createViewer(host.fragment)]);
  assert.equal(host.resumable, true);
  for (let i = 0; i < 4; i++) await host.send(boardOf(game));
  for (const read of viewers) assert.deepEqual((await read()).board, boardOf(game));
  const old = requests.filter(r => r.method === 'POST').at(-1);
  assert.equal(keys.size, 1);
  const [privateKey] = keys.values();
  assert.equal(privateKey.type, 'private');
  assert.equal(privateKey.extractable, false);
  assert.ok(!JSON.stringify([...tab]).includes('Артём'));
  assert.ok(!JSON.stringify([...keys.keys()]).includes(host.fragment));

  for (let i = 1; i <= 2; i++) {
    const resumed = await restoreHost(game.id);
    assert.equal(resumed.fragment, host.fragment);
    game.rounds.push({ id: String(i), type: 'adjust', adjustments: [15, 0, 0] });
    await resumed.send(boardOf(game));
    for (const read of viewers) assert.deepEqual((await read()).board, boardOf(game));
  }
  assert.equal(packets.size, 1);
  packets.set(old.url, old.body);
  await assert.rejects(viewers[0](), /Устаревшие/);
  const resumed = await restoreHost(game.id);
  await resumed.send(null);
  for (const read of viewers) assert.deepEqual(await read(), { ended: true });
  assert.equal(await restoreHost(game.id), null);
  assert.equal(tab.size + keys.size, 0);
});

test('в другую партию и в новую вкладку показ не переносится', async t => {
  relay(t);
  const { tab, keys } = browserStorage(t);
  const game = gameOfThree();
  const host = await createHost(game.id);
  await host.send(boardOf(game));
  const [key, value] = [...tab][0];
  const navigation = t.mock.method(performance, 'getEntriesByType', () => [{ type: 'navigate' }]);
  assert.equal(await restoreHost(game.id), null);
  assert.equal(tab.size, 0);
  assert.equal(keys.size, 1);
  navigation.mock.restore();
  tab.set(key, value);
  assert.equal(await restoreHost(gameOfThree().id), null);
  assert.equal(await restoreHost(game.id), null);
  assert.equal(tab.size + keys.size, 0);
});

test('если браузер запрещает хранить ключ или сеанс, показ доступен до обновления', async t => {
  relay(t);
  const { keys } = browserStorage(t);
  const game = gameOfThree();
  const deny = () => { throw new Error('Storage disabled'); };
  for (const [obj, method] of [[indexedDB, 'open'], [sessionStorage, 'setItem']]) {
    const blocked = t.mock.method(obj, method, deny);
    const host = await createHost(game.id);
    const read = await createViewer(host.fragment);
    await host.send(boardOf(game));
    assert.equal(host.resumable, false);
    assert.deepEqual((await read()).board, boardOf(game));
    assert.equal(await restoreHost(game.id), null);
    blocked.mock.restore();
  }
  assert.equal(keys.size, 0);
});

test('пауза при уходе со страницы не завершает показ, ручная остановка сразу запрещает восстановление', async t => {
  const sent = [];
  let release, forgotten = 0;
  const stream = broadcast({
    forget() { forgotten++; },
    send: board => new Promise(resolve => { sent.push(board); release = resolve; }),
  }, () => {});
  t.after(() => stream.stop());
  stream.update(1);
  stream.update(2);
  stream.pause();
  release();
  await drain();
  stream.resend();
  assert.deepEqual(sent, [1]);
  assert.equal(forgotten, 0);
  stream.resume();
  assert.deepEqual(sent, [1, 2]);
  stream.stop();
  assert.equal(forgotten, 1);
  release();
  await drain();
  assert.deepEqual(sent, [1, 2, null]);
  release();
});

test('два зрителя получают один счёт, изменения и отмену без доступа к записи и архиву', async t => {
  const { requests } = relay(t);
  const game = gameOfThree();
  game.games = [{ private: 'запись из архива' }];
  const host = await createHost();
  const first = await createViewer(host.fragment);
  const second = await createViewer(host.fragment);
  assert.equal(first.send, undefined);
  assert.deepEqual(await first(), { missing: true });

  await host.send(boardOf(game));
  const initial = await first();
  assert.deepEqual(initial.board.scores, [0, 0, 0]);
  initial.board.scores[0] = 900;
  assert.deepEqual((await second()).board.scores, [0, 0, 0]);
  assert.deepEqual(await first(), { unchanged: true });
  game.rounds.push({ id: 'secret-round-id', type: 'rospis', contractor: 1, dealer: 0, bid: 200, note: 'личная заметка' });
  await host.send(boardOf(game));
  const [a, b] = await Promise.all([first(), second()]);
  assert.deepEqual(a.board, b.board);
  assert.deepEqual(a.board.scores, [100, -200, 100]);
  assert.deepEqual(a.board.players, game.players);
  assert.deepEqual(a.board.rows[0].round, { type: 'rospis', contractor: 1, dealer: 0, bid: 200 });
  const privateValues = [game.id, game.createdAt, game.rounds[0].id, game.rounds[0].note, game.games[0].private];
  for (const value of privateValues) assert.ok(!JSON.stringify(a.board).includes(value));

  game.rounds.pop();
  await host.send(boardOf(game));
  for (const read of [first, second]) assert.deepEqual((await read()).board, boardOf(game));
  assert.equal(requests.filter(r => r.method === 'POST').length, 3);
  for (const r of requests) {
    assert.equal(r.credentials, 'omit');
    assert.equal(r.referrerPolicy, 'no-referrer');
    if (r.method === 'GET') assert.equal(r.body, undefined);
    const request = decodeURIComponent(JSON.stringify(r));
    for (const value of [...privateValues, ...game.players, host.fragment.slice(3, 43)]) {
      assert.ok(!request.includes(value));
    }
  }
});

test('ссылка привязана к одной партии, подмена, повреждение и повтор старого снимка отклоняются', async t => {
  const { requests, packets } = relay(t);
  const host = await createHost();
  await assert.rejects(createViewer(host.fragment.slice(0, -1)));
  assert.equal(requests.length, 0);
  const read = await createViewer(host.fragment);
  const board = boardOf(gameOfThree());
  await host.send(board);
  const [{ url, body }] = requests;
  await read();
  await host.send({ ...board, scores: [10, 0, 0] });
  assert.equal((await read()).board.scores[0], 10);
  packets.set(url, body);
  await assert.rejects(read(), /Устаревшие/);
  packets.set(url, (body[0] === 'A' ? 'B' : 'A') + body.slice(1));
  await assert.rejects(read(), /подпись/);

  const other = await createHost();
  const readOther = await createViewer(other.fragment);
  assert.deepEqual(await readOther(), { missing: true });
  await other.send(board);
  assert.notEqual(requests.at(-1).url, url);
  packets.set(url, requests.at(-1).body);
  await assert.rejects(read(), /подпись/);
  assert.deepEqual((await readOther()).board, board);
});

test('просроченный счёт виден как устаревший у нового и подключённого зрителя, затем показ восстанавливается', async t => {
  const { packets } = relay(t);
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const host = await createHost();
  const read = await createViewer(host.fragment);
  const board = boardOf(gameOfThree());
  await host.send(board);
  assert.equal((await read()).sent, now);
  now += STALE_MS + 1;
  assert.deepEqual(await read(), { stale: true });
  const late = await createViewer(host.fragment);
  assert.deepEqual(await late(), { stale: true });
  await host.send(board);
  for (const viewer of [read, late]) assert.deepEqual(await viewer(), { board, sent: now });
  await host.send(null);
  assert.deepEqual(await read(), { ended: true });
  await assert.rejects(host.send(board), /завершён/);
  assert.deepEqual(await late(), { ended: true });
  packets.clear();
  assert.deepEqual(await read(), { ended: true });
});

test('показ вчетвером с длинными именами помещается в 2000 байт и сохраняет последнюю сдачу', async t => {
  const { requests } = relay(t);
  const game = createGame(['甲', '乙', '丙', '丁'].map(ch => ch.repeat(24)));
  for (let i = 0; i < 8; i++) {
    game.rounds.push({ id: String(i), type: 'play', dealer: i % 4, contractor: (i + 1) % 4, bid: 200, points: [0, 0, 0, 0] });
  }
  const board = boardOf(game);
  const host = await createHost();
  await host.send(board);
  assert.ok(Buffer.byteLength(requests[0].body) <= 2000);
  const read = await createViewer(host.fragment);
  const result = (await read()).board;
  assert.equal(board.rows.length, 4);
  assert.ok(result.rows.length > 0);
  assert.deepEqual(result, { ...board, rows: board.rows.slice(-result.rows.length) });
  const ledger = renderLedger(result, result, 'watch');
  assert.match(ledger, /№ 8/);
  assert.match(ledger, /Сдаёт, пропускает/);
});

test('зритель получает номера бочек и причины штрафов без заметок и произвольных полей', async t => {
  const { requests } = relay(t);
  const game = createGame(['甲', '乙', '丙', '丁'].map(ch => ch.repeat(24)));
  const note = 'приватный текст';
  for (let i = 0; i < 4; i++) {
    game.rounds.push({ id: String(i), type: 'play', dealer: i, contractor: (i + 1) % 4, bid: 150, points: [0, 0, 0, 0], note });
  }
  const state = deriveGame(game);
  state.barrelNumbers = [3, 5, 1, 0];
  const events = [
    [['miss', 150, 0, 0], ['short', 120, 0], ['fall', 3, 2, 120]],
    [['turn', 5, 3], ['zero', 5, 3]], [['fine', 1, 2]], [],
  ];
  state.rows.at(-1).events = events.map(list => [...list, ['note', note], ['adjust', note], ['win', 1, 2, 3]]);
  const board = snapshot(game, state);
  assert.ok(!JSON.stringify(board).includes(note));
  const host = await createHost();
  await host.send(board);
  assert.ok(Buffer.byteLength(requests[0].body) <= 2000);
  const read = await createViewer(host.fragment);
  const { board: result } = await read();
  assert.deepEqual(result.players, game.players);
  assert.deepEqual(result.barrelNumbers, [3, 5, 1, 0]);
  assert.deepEqual(result.rows.at(-1).events, events);
  assert.deepEqual(result.rows.at(-1).boltEvents, state.rows.at(-1).boltEvents);
});

test('если даже одна запись не помещается, сохраняются все события и различимые имена', async t => {
  const { requests } = relay(t);
  const game = createGame(['а', 'б', 'в', 'г'].map(ch => '\u0001'.repeat(23) + ch));
  game.rounds.push({ id: 'a', type: 'play', dealer: 0, contractor: 1, bid: 100, points: [0, 0, 0, 0] });
  const board = boardOf(game);
  board.rows[0].events = game.players.map(() => Array(5).fill(['fall', 5000, 20, 1000]));
  const host = await createHost();
  await host.send(board);
  assert.ok(Buffer.byteLength(requests[0].body) <= 2000);
  const read = await createViewer(host.fragment);
  const { board: result } = await read();
  assert.equal(new Set(result.players).size, 4);
  assert.notDeepEqual(result.players, game.players);
  assert.deepEqual(result.rows, board.rows);
});

test('зритель читает старые снимки и отклоняет некорректные коды событий и номера бочек', async t => {
  relay(t);
  const game = gameOfThree();
  game.rounds.push({ id: 'a', type: 'adjust', adjustments: [0, -100, 0] });
  const board = boardOf(game);
  delete board.barrelNumbers;
  delete board.rows[0].events;
  const host = await createHost();
  const read = await createViewer(host.fragment);
  await host.send(board);
  assert.deepEqual((await read()).board, board);
  for (const bad of [[1, 2], [1, -1, 0], [1, '2', 0]]) {
    await host.send({ ...board, barrelNumbers: bad });
    await assert.rejects(read(), /прочитать счёт/);
  }
  for (const bad of [[['note', 1]], [['miss', 150]], [['adjust', '100']], [['fall', 1, -2, 120]], Array(6).fill(['entry', 1])]) {
    await host.send({ ...board, rows: [{ ...board.rows[0], events: [[], bad, []] }] });
    await assert.rejects(read(), /прочитать счёт/);
  }
});

test('зритель видит быстрый результат, четыре туза и падение без вымышленного нуля', async t => {
  const { requests } = relay(t);
  const game = gameOfThree();
  const host = await createHost();
  const read = await createViewer(host.fragment);
  game.rounds.push(
    { id: 'start', type: 'adjust', adjustments: [880, 0, 0] },
    { id: 'first', type: 'play', dealer: 0, contractor: 0, bid: 200, taken: false, points: [null, 30, 50], aces: 1, note: 'секрет' },
    { id: 'second', type: 'play', dealer: 1, contractor: 2, bid: 250, taken: true, points: [30, 25, null], aces: 2 },
  );
  const expected = boardOf(game);
  await host.send(expected);
  const { board } = await read();
  assert.ok(Buffer.byteLength(requests[0].body) <= 2000);
  assert.deepEqual(board.scores, [790, 255, 300]);
  assert.deepEqual(board.bolts, [0, 0, 0]);
  assert.equal(board.rows.at(-1).round.taken, true);
  assert.equal(board.rows.at(-1).round.aces, 2);
  assert.equal(board.rows.at(-1).round.points, undefined);
  const html = renderLedger(board, board, 'watch');
  assert.match(html, /Не взял заказ · 200/);
  assert.match(html, /Падение · −120/);
  assert.match(html, /Взял заказ · 250/);
  assert.equal(html.match(/Тузовый марьяж · \+200/g)?.length, 2);
  assert.doesNotMatch(html, /секрет|Недобор · 0|Ходы закончились|Болт 1/);
  for (const patch of [{ taken: 0 }, { aces: 4 }, { aces: 'текст' }]) {
    const invalid = structuredClone(expected);
    Object.assign(invalid.rows.at(-1).round, patch);
    await host.send(invalid);
    await assert.rejects(read(), /прочитать счёт/);
  }
});

test('табло экранирует имена, показывает болты и сброс на 555 без кнопок редактирования', () => {
  const game = createGame(['<img src=x>', 'Саша', 'Дима'], { boltEvery: 1 });
  game.rounds.push(
    { id: 'a', type: 'adjust', adjustments: [455, 0, 0] },
    { id: 'b', type: 'play', contractor: 0, dealer: 0, bid: 100, points: [100, 0, 20] },
  );
  const board = boardOf(game);
  const cards = renderPlayers(board.players, board.rules, board);
  const ledger = renderLedger(board, board, 'watch');
  assert.match(cards, /&lt;img src=x&gt;/);
  assert.match(cards, /Сброс болтов/);
  assert.match(ledger, /555 → 0/);
  assert.match(ledger, /Болт 1\/1/);
  assert.doesNotMatch(cards + ledger, /<img|<button|data-action=/);
});

test('при задержке отправки остаётся только свежий счёт, остановка заменяет очередь и идёт последней', async t => {
  const sent = [], statuses = [];
  let release;
  const host = { send: board => new Promise(resolve => { sent.push(board); release = resolve; }) };
  const stream = broadcast(host, status => statuses.push(status));
  t.after(() => stream.stop());
  stream.update({ score: 1 });
  stream.update({ score: 2 });
  stream.update({ score: 3 });
  assert.deepEqual(sent, [{ score: 1 }]);
  release();
  await drain();
  assert.deepEqual(sent, [{ score: 1 }, { score: 3 }]);
  stream.update({ score: 4 });
  stream.stop();
  stream.stop();
  const statusCount = statuses.length;
  assert.equal(sent.length, 2);
  release();
  await drain();
  assert.deepEqual(sent, [{ score: 1 }, { score: 3 }, null]);
  release();
  await drain();
  stream.resend();
  stream.update({ score: 5 });
  assert.equal(sent.length, 3);
  assert.equal(statuses.length, statusCount);
});

test('очередь для троих и четверых видна в карточках ведущего и зрителей', () => {
  for (const players of [['А', 'Б', 'В'], ['А', 'Б', 'В', 'Г']]) {
    const game = createGame(players);
    for (let dealer = 0; dealer < players.length; dealer++) {
      const state = deriveGame(game);
      const board = snapshot(game, state);
      const html = renderPlayers(players, game.rules, state);
      assert.equal(html, renderPlayers(players, board.rules, board));
      const roles = [...html.matchAll(/class="seat-role" data-player="(\d)"[\s\S]*?<span>(.*?)<\/span>/g)];
      assert.deepEqual(roles.map(m => [Number(m[1]), m[2]]), [
        [dealer, 'Сдаёт'], [(dealer + 1) % players.length, 'На 100'], [(dealer + players.length - 1) % players.length, 'Снимает'],
      ]);
      game.rounds.push({ id: String(dealer), type: 'rospis', dealer, contractor: (dealer + 1) % players.length, bid: 100 });
    }
  }
});

test('болты появляются с первого нуля, а в журнале видны оба штрафа и сброс', () => {
  const game = gameOfThree();
  const cards = () => renderPlayers(game.players, game.rules, boardOf(game));
  assert.doesNotMatch(cards(), /bolt-counter|Болты 0/);
  for (let dealer = 0; dealer < 3; dealer++) {
    game.rounds.push({ id: String(dealer), type: 'play', dealer, contractor: 0, bid: 150, points: [0, 120, 2] });
    assert.equal((cards().match(/class="bolt-icon"/g) || []).length, (dealer + 1) % 3);
    const latest = boardOf(game);
    const html = renderLedger(latest, latest, 'watch');
    assert.match(html, new RegExp('Болт ' + (dealer + 1) + '/3'));
    assert.match(html, /Округление 2 → 0/);
    if (dealer === 2) {
      assert.match(html, /Недобор · 0 из 150 · −150/);
      assert.match(html, /−100 за 3 болта/);
      assert.match(html, /Сброс болтов/);
      assert.match(html, /−250/);
    }
  }
});

test('зритель видит номер и предстоящий ход бочки, в журнале остаётся причина каждого падения', async t => {
  relay(t);
  const game = gameOfThree();
  const host = await createHost();
  const viewer = await createViewer(host.fragment);
  game.rounds.push({ id: 'start', type: 'adjust', adjustments: [880, 0, 0] });
  for (let n = 1; n <= 3; n++) {
    const add = round => game.rounds.push({ id: String(game.rounds.length), dealer: deriveGame(game).dealer, ...round });
    add({ type: 'play', contractor: 1, bid: 100, points: [10, 100, 10] });
    await host.send(boardOf(game));
    const { board } = await viewer();
    const html = renderPlayers(board.players, board.rules, board);
    assert.ok(html.includes('Бочка № ' + n));
    assert.match(html, /Ход 2\/3/);
    assert.doesNotMatch(html, />880</);
    add({ type: 'rospis', contractor: 0, bid: 200 });
    await host.send(boardOf(game));
    const result = (await viewer()).board;
    const ledger = renderLedger(result, result, 'watch');
    assert.match(ledger, /Роспись/);
    assert.ok(ledger.includes('Бочка № ' + n + ' · ход 2/3'));
    assert.match(ledger, n === 3 ? /Третье падение → 0/ : /Падение · −120/);
    if (n < 3) add({ type: 'play', contractor: 0, bid: 120, points: [120, 10, 10] });
  }
});
