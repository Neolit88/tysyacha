import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { setImmediate as drain } from 'node:timers/promises';
import vm from 'node:vm';
import * as board from './board.js';
import { createGame, deriveGame } from './engine.js';
import { snapshot, STALE_MS } from './live.js';

const source = await readFile(new URL('./watch.js', import.meta.url), 'utf8');
const markup = await readFile(new URL('./watch.html', import.meta.url), 'utf8');
const game = createGame(['Аня', 'Миша', 'Оля']);
const live = { board: snapshot(game, deriveGame(game)), sent: Date.now() };

async function fire(target, type = 'click') {
  target.dispatchEvent(new Event(type));
  await drain();
}

// Use the viewer script with real score rendering, a fake relay and no system settings.
async function viewer({ native = true, wake = true, initial = live } = {}) {
  const nodes = {};
  for (const [tag, id] of markup.matchAll(/<\w+ [^>]*\bid="([^"]+)"[^>]*>/g)) {
    nodes[id] = Object.assign(new EventTarget(), {
      hidden: /\bhidden\b/.test(tag), dataset: {}, textContent: '',
      'aria-pressed': tag.match(/aria-pressed="([^"]+)"/)?.[1],
      setAttribute(key, value) { this[key] = String(value); },
      replaceChildren() { this.innerHTML = ''; },
    });
  }
  const classes = new Set();
  const root = { classList: {
    toggle(name, on) { if (on) classes.add(name); else classes.delete(name); },
    contains: name => classes.has(name),
  } };
  const document = Object.assign(new EventTarget(), {
    documentElement: root, hidden: false, fullscreenElement: null, querySelector: id => nodes[id.slice(1)],
  });
  if (native) {
    document.fullscreenEnabled = true;
    root.requestFullscreen = () => { document.fullscreenElement = root; return fire(document, 'fullscreenchange'); };
    document.exitFullscreen = () => { document.fullscreenElement = null; return fire(document, 'fullscreenchange'); };
  }
  const locks = [];
  const navigator = {};
  if (wake) navigator.wakeLock = { async request(type) {
    assert.equal(type, 'screen');
    const lock = Object.assign(new EventTarget(), {
      released: false,
      async release() { this.released = true; this.dispatchEvent(new Event('release')); },
    });
    locks.push(lock);
    return lock;
  } };
  const window = new EventTarget();
  let packet = initial;
  vm.runInNewContext(source.replace(/^import .+;$/gm, ''), {
    ...board, createViewer: async () => async () => packet, STALE_MS,
    document, navigator, window, location: { hash: '#demo' }, setTimeout() {}, clearTimeout() {},
  }, { filename: 'watch.js' });
  await drain();
  return {
    document, root, nodes, locks, navigator, full: nodes.fullscreen, awake: nodes['keep-awake'],
    receive(next) { packet = next; return fire(window, 'online'); },
    hide(hidden) { document.hidden = hidden; return fire(document, 'visibilitychange'); },
  };
}

test('кнопки доступны после подключения, системный выход меняет состояние табло', async () => {
  const { nodes, full, document, root, receive } = await viewer({ initial: { missing: true } });
  assert.equal(nodes['display-controls'].hidden, true);
  await receive(live);
  assert.equal(nodes['display-controls'].hidden, false);
  assert.match(nodes.board.innerHTML, /Аня/);
  await fire(full);
  assert.equal(document.fullscreenElement, root);
  assert.equal(full['aria-pressed'], 'true');
  await document.exitFullscreen();
  assert.equal(full['aria-pressed'], 'false');
  assert.equal(root.classList.contains('board-focus'), false);
  await fire(full);
  await fire(full);
  assert.equal(document.fullscreenElement, null);
});

test('без Fullscreen API и при отказе браузера можно развернуть и свернуть крупное табло', async () => {
  for (const native of [false, true]) {
    const { root, full } = await viewer({ native });
    if (native) root.requestFullscreen = async () => { throw new Error('Denied'); };
    await fire(full);
    assert.equal(root.classList.contains('board-focus'), true);
    await fire(full);
    assert.equal(root.classList.contains('board-focus'), false);
  }
});

test('экран остаётся включённым только по запросу и в активной вкладке', async () => {
  const { awake, locks, hide } = await viewer();
  assert.equal(locks.length, 0);
  await fire(awake);
  assert.equal(awake['aria-pressed'], 'true');
  await hide(true);
  assert.equal(locks[0].released, true);
  await hide(false);
  assert.equal(locks.length, 2);
  assert.equal(awake['aria-pressed'], 'true');
  await fire(awake);
  assert.equal(locks[1].released, true);
  assert.equal(awake['aria-pressed'], 'false');
  await hide(true);
  await hide(false);
  assert.equal(locks.length, 2);
});

test('завершение показа или устаревший счёт возвращают обычную автоблокировку', async () => {
  for (const packet of [{ ended: true }, { stale: true }, { missing: true }]) {
    const { nodes, locks, awake, full, document, receive } = await viewer();
    await fire(full);
    await fire(awake);
    await receive(packet);
    assert.equal(locks[0].released, true);
    assert.equal(document.fullscreenElement, null);
    assert.equal(nodes['display-controls'].hidden, true);
  }
});

test('обновление сохраняет подсветку, а отзыв разрешения системой снимает галочку', async () => {
  const { awake, receive, locks, nodes } = await viewer();
  await fire(awake);
  await receive({ board: { ...live.board, scores: [50, 0, 0] } });
  assert.equal(locks.length, 1);
  assert.equal(locks[0].released, false);
  await locks[0].release();
  assert.equal(awake['aria-pressed'], 'false');
  assert.ok(nodes['display-message'].textContent);
});

test('при отсутствии Wake Lock или отказе устройства кнопка не сообщает об успехе', async () => {
  for (const wake of [false, true]) {
    const { navigator, awake, nodes } = await viewer({ wake });
    if (wake) navigator.wakeLock.request = async () => { throw new Error('Denied'); };
    await fire(awake);
    assert.equal(awake['aria-pressed'], 'false');
    assert.ok(nodes['display-message'].textContent);
    assert.equal(nodes.connection.dataset.state, 'live');
  }
});

test('опоздавшее разрешение Wake Lock освобождается после остановки показа', async () => {
  const { navigator, awake, receive, locks } = await viewer();
  const { request } = navigator.wakeLock;
  let grant;
  navigator.wakeLock.request = type => new Promise(resolve => { grant = () => resolve(request(type)); });
  await fire(awake);
  await receive({ ended: true });
  grant();
  await drain();
  assert.equal(locks[0].released, true);
  assert.equal(awake['aria-pressed'], 'false');
});
