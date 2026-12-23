import assert from 'node:assert/strict';
import test from 'node:test';
import { webcrypto } from 'node:crypto';
import { setImmediate as drain } from 'node:timers/promises';
import { createGame, deriveGame } from './engine.js';
import { renderLedger, renderPlayers } from './board.js';
import { broadcast, createHost, createViewer, snapshot, STALE_MS } from './live.js';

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
