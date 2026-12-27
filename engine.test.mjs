import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_RULES, createGame, dealPoints, deriveGame, upgradeBoltRules, validateGame, validateRound } from './engine.js';

let sequence = 0;
const names = ['Артём', 'Миша', 'Саша'];
const game = rules => createGame(names, rules);
function add(current, values) {
  const state = deriveGame(current);
  const round = { id: `round-${++sequence}`, dealer: state.dealer, ...values };
  const errors = validateRound(current, round);
  assert.deepEqual(errors, [], errors.join('; '));
  current.rounds.push(round);
  return deriveGame(current);
}
const play = (contractor, bid, points, noTricks) => ({ type: 'play', contractor, bid, points, ...(noTricks ? { noTricks } : {}) });
const rospis = (contractor, bid) => ({ type: 'rospis', contractor, bid });
const adjust = adjustments => ({ type: 'adjust', adjustments });
function atBarrel(rules = {}) {
  const current = game(rules);
  add(current, adjust([880, 0, 0]));
  return current;
}
function oldBarrel(rules = {}) {
  const current = game({ barrelAttemptMode: 'contract', ...rules });
  current.scoringVersion = 3;
  add(current, { ...adjust([880, 0, 0]), scoringVersion: 3 });
  return current;
}

test('создание партии нормализует имена и независимо копирует настройки', () => {
  const inputNames = [' Артём ', 'Миша', 'Саша'];
  const settings = { rounding: 1 };
  const current = createGame(inputNames, settings);
  assert.deepEqual(current.players, names);
  assert.equal(current.rules.rounding, 1);
  inputNames[0] = 'Изменено';
  settings.rounding = 10;
  assert.equal(current.players[0], 'Артём');
  assert.equal(current.rules.rounding, 1);
  assert.equal(current.scoringVersion, 4);
  assert.equal(current.rules.barrelAttemptMode, 'everyRound');
  assert.equal(DEFAULT_RULES.rounding, 5);
  assert.deepEqual(validateGame(current), []);
});

test('выполненный заказ начисляется целиком, защита округляется до ближайших пяти', () => {
  const state = add(game(), play(0, 120, [125, 47, 18]));
  assert.deepEqual(state.scores, [120, 45, 20]);
  assert.deepEqual(state.rows[0].deltas, [120, 45, 20]);
  assert.equal(state.dealer, 1);
  assert.equal(state.roundCount, 1);
});

test('проверка заказа использует исходные очки, а не округлённые', () => {
  const state = add(game(), play(0, 150, [148, 28, 67]));
  assert.deepEqual(state.scores, [-150, 30, 65]);
});

test('точное выполнение заказа и отключение округления', () => {
  const state = add(game({ rounding: 1 }), play(0, 120, [120, 47, 18]));
  assert.deepEqual(state.scores, [120, 47, 18]);
  const tens = add(game({ rounding: 10 }), play(0, 120, [120, 45, 14]));
  assert.deepEqual(tens.scores, [120, 50, 10]);
});

test('ноль даёт болт автоматически, а округление до нуля — нет', () => {
  const state = add(game(), play(0, 100, [100, 0, 1]));
  assert.deepEqual(state.scores, [100, 0, 0]);
  assert.deepEqual(state.bolts, [0, 1, 0]);
  assert.deepEqual(state.rows[0].boltEvents, [null, { count: 1, penalty: null }, null]);
  assert.deepEqual(state.rows[0].events[2], [['roundZero', 1]]);
});

test('третий болт списывает 100, в журнале остаётся событие, счётчик начинается заново', () => {
  const current = game();
  for (let index = 0; index < 3; index++) add(current, play(0, 100, [100, 0, 20]));
  const state = deriveGame(current);
  assert.deepEqual(state.scores, [300, -100, 60]);
  assert.deepEqual(state.bolts, [0, 0, 0]);
  assert.deepEqual(state.rows.map(row => row.boltEvents[1]), [
    { count: 1, penalty: null }, { count: 2, penalty: null }, { count: 3, penalty: 100 },
  ]);
  assert.deepEqual(state.rows.map(row => row.bolts[1]), [1, 2, 0]);
  assert.ok(state.rows[2].notes.some(note => note.includes('штраф')));
  const next = add(current, play(0, 100, [100, 0, 20]));
  assert.deepEqual(next.bolts, [0, 1, 0]);
  assert.equal(next.scores[1], -100);
});

test('ноль заказчика и защитника учитывается раздельно, штраф дополняет потерю заказа', () => {
  const current = game();
  for (let i = 0; i < 3; i++) add(current, play(0, 100, [0, 0, 120]));
  const state = deriveGame(current);
  assert.deepEqual(state.scores, [-400, -100, 360]);
  assert.deepEqual(state.rows[2].deltas, [-200, -100, 120]);
  assert.deepEqual(state.rows[2].events[0], [['miss', 100, 0, 100]]);
  assert.deepEqual(state.rows[2].boltEvents, [{ count: 3, penalty: 100 }, { count: 3, penalty: 100 }, null]);
  current.rounds[0].points = [0, 10, 110];
  const fixed = deriveGame(current);
  assert.deepEqual(fixed.scores, [-400, 10, 350]);
  assert.deepEqual(fixed.bolts, [0, 2, 0]);
  assert.deepEqual(fixed.rows[2].boltEvents[1], { count: 2, penalty: null });
  current.rounds.pop();
  assert.deepEqual(deriveGame(current).bolts, [2, 1, 0]);
});

test('роспись и нули корректировки без отметки сохраняют счётчик болтов', () => {
  const current = game();
  add(current, play(0, 100, [100, 0, 20]));
  add(current, adjust([0, 0, 0]));
  add(current, { ...adjust([0, 0, 0]), adjustBolts: [false, false, false] });
  const state = add(current, rospis(1, 100));
  assert.deepEqual(state.bolts, [0, 1, 0]);
  for (const row of state.rows.slice(1)) assert.deepEqual(row.boltEvents, [null, null, null]);
});

test('в старой партии нулевые поправки остаются без болтов после обновления', () => {
  const old = oldBarrel();
  for (let i = 0; i < 3; i++) add(old, { ...adjust([0, 0, 20]), scoringVersion: 3 });
  const state = deriveGame(upgradeBoltRules(old));
  assert.deepEqual(state.scores, [880, 0, 60]);
  assert.deepEqual(state.bolts, [0, 0, 0]);
  assert.deepEqual(state.barrels[0], { attempts: 0 });
  assert.equal(state.roundCount, 0);
});

test('ручные болты применяются к отмеченным игрокам и не тратят ход на бочке', () => {
  const current = createGame([...names, 'Лена']);
  add(current, adjust([0, 880, 0, 0]));
  const state = add(current, { ...adjust([0, 0, -20, 0]), adjustBolts: [false, true, false, true] });
  assert.deepEqual(state.bolts, [0, 1, 0, 1]);
  assert.deepEqual(state.scores, [0, 880, -20, 0]);
  assert.deepEqual(state.barrels[1], { attempts: 0 });
  assert.equal(state.dealer, 0);
  assert.equal(state.roundCount, 0);
  const row = state.rows.at(-1);
  assert.deepEqual(row.boltEvents, [null, { count: 1, penalty: null }, null, { count: 1, penalty: null }]);
  row.round.adjustBolts[1] = false;
  assert.equal(current.rounds.at(-1).adjustBolts[1], true);
});

test('автоматические и ручные болты складываются, отмена возвращает счёт и два болта', () => {
  const current = game();
  const mark = { ...adjust([0, 0, 0]), adjustBolts: [false, true, false] };
  add(current, play(0, 100, [100, 0, 20]));
  const before = add(current, mark);
  assert.deepEqual(before.bolts, [0, 2, 0]);
  const state = add(current, mark);
  assert.deepEqual(state.scores, [100, -100, 20]);
  assert.deepEqual(state.bolts, [0, 0, 0]);
  assert.equal(state.roundCount, 1);
  assert.equal(state.dealer, 1);
  assert.deepEqual(state.rows.at(-1).boltEvents[1], { count: 3, penalty: 100 });
  assert.deepEqual(deriveGame(JSON.parse(JSON.stringify(current))), state);
  current.rounds.pop();
  assert.deepEqual(deriveGame(current), before);
  const replay = add(current, play(0, 100, [100, 0, 20]));
  assert.equal(replay.scores[1], -100);
  assert.equal(replay.bolts[1], 0);
});

test('штраф за ручной болт снимает с бочки и обнуляет счёт при третьем срыве', () => {
  const current = atBarrel({ boltEvery: 1, boltPenalty: 75 });
  for (let number = 1; number <= 3; number++) {
    const state = add(current, { ...adjust([0, 0, 0]), adjustBolts: [true, false, false] });
    assert.equal(state.scores[0], number === 3 ? 0 : 805);
    assert.equal(state.barrels[0], null);
    assert.equal(state.roundCount, 0);
    assert.deepEqual(state.rows.at(-1).boltEvents[0], { count: 1, penalty: 75 });
    assert.deepEqual(state.rows.at(-1).events[0][0], ['fine', number, 1]);
    if (number < 3) add(current, adjust([75, 0, 0]));
    else assert.deepEqual(state.rows.at(-1).events[0][1], ['zero', 3, 1]);
  }
});

test('в корректировке проверяются тип и число отметок, болт разрешён только при нуле', () => {
  const current = game();
  const base = { id: 'check', ...adjust([5, 0, -10]) };
  assert.deepEqual(validateRound(current, { ...base, adjustBolts: [false, true, false] }), []);
  for (const adjustBolts of [null, true, [], [false, true], [false, 'true', false], [0, 1, 0],
    [true, false, false], [false, false, true], [false, true, false, false]]) {
    const round = { ...base, adjustBolts };
    assert.ok(validateRound(current, round).length);
    assert.ok(validateGame({ ...current, rounds: [round] }).length);
  }
});

test('миграция сохраняет старые штрафы и два болта до нового автоматического штрафа', () => {
  const previous = game({ boltPenalty: 120, rospisReward: 60 });
  delete previous.scoringVersion;
  add(previous, play(0, 100, [100, 0, 20]));
  for (let i = 0; i < 5; i++) {
    const round = play(0, 100, [100, 0, 20], [false, true, false]);
    if (i > 0) round.scoringVersion = 2;
    add(previous, round);
  }
  const before = deriveGame(previous);
  assert.deepEqual(before.scores, [600, -120, 120]);
  assert.deepEqual(before.bolts, [0, 2, 0]);
  const current = upgradeBoltRules(previous);
  assert.equal(previous.rules.boltPenalty, 120);
  assert.equal(current.rules.boltPenalty, 100);
  assert.equal(current.legacyBoltPenalty, 120);
  assert.deepEqual(deriveGame(current), before);
  assert.deepEqual(before.rows[0].boltEvents, [null, null, null]);
  assert.deepEqual(before.rows[3].boltEvents[1], { count: 3, penalty: 120 });
  const state = add(current, { ...play(0, 100, [100, 0, 20]), scoringVersion: 3 });
  assert.deepEqual(state.scores, [700, -220, 140]);
  assert.deepEqual(state.bolts, [0, 0, 0]);
  assert.deepEqual(state.rows.at(-1).boltEvents[1], { count: 3, penalty: 100 });
  assert.deepEqual(deriveGame(upgradeBoltRules(JSON.parse(JSON.stringify(current)))), state);
});

test('после обновления настроенные штрафы сохраняются, включая выбранные вручную 120', () => {
  const custom = game({ boltEvery: 1, boltPenalty: 75 });
  delete custom.scoringVersion;
  const upgraded = upgradeBoltRules(custom);
  assert.equal(upgraded.rules.boltPenalty, 75);
  assert.equal(add(upgraded, play(0, 100, [100, 0, 20])).scores[1], -75);
  upgraded.rules.boltPenalty = 120;
  assert.equal(upgradeBoltRules(JSON.parse(JSON.stringify(upgraded))).rules.boltPenalty, 120);
  assert.equal(upgradeBoltRules(game({ boltPenalty: 120 })).rules.boltPenalty, 120);
});

test('версия 3 применяет роспись пополам и 555 при продолжении старой партии', () => {
  const previous = game({ boltPenalty: 120, rospisReward: 60 });
  delete previous.scoringVersion;
  add(previous, adjust([395, 0, 0]));
  add(previous, rospis(1, 200));
  const current = upgradeBoltRules(previous);
  const state = add(current, { ...rospis(1, 200), scoringVersion: 3 });
  assert.deepEqual(state.rows[1].scores, [455, -200, 60]);
  assert.deepEqual(state.scores, [0, -400, 160]);
  assert.deepEqual(state.rows[2].resets, [0]);
});

test('накопительные болты сохраняются между сдачами со взятками', () => {
  const current = game();
  add(current, play(0, 100, [100, 0, 20], [false, true, false]));
  add(current, play(0, 100, [100, 1, 20]));
  const state = add(current, play(0, 100, [100, 0, 20], [false, true, false]));
  assert.equal(state.bolts[1], 2);
});

test('последовательные болты обнуляются сдачей с набранными очками', () => {
  const current = game({ boltMode: 'consecutive' });
  add(current, play(0, 100, [100, 0, 20], [false, true, false]));
  add(current, play(0, 100, [100, 1, 20]));
  const state = add(current, play(0, 100, [100, 0, 20], [false, true, false]));
  assert.equal(state.bolts[1], 1);
});

test('отключённые болты не начисляют штрафы', () => {
  const current = game({ boltsEnabled: false, boltEvery: 1 });
  const state = add(current, play(0, 100, [100, 0, 20], [false, true, false]));
  assert.equal(state.scores[1], 0);
  assert.equal(state.bolts[1], 0);
  assert.deepEqual(state.rows[0].boltEvents, [null, null, null]);
  const manual = add(current, { ...adjust([0, 0, 0]), adjustBolts: [false, true, false] });
  assert.deepEqual(manual.scores, state.scores);
  assert.deepEqual(manual.rows.at(-1).boltEvents, [null, null, null]);
});

test('вчетвером сдающий сидит вне сдачи, очередь учитывает только игровые записи', () => {
  const current = createGame([...names, 'Лена']);
  add(current, adjust([0, 10, 0, 0]));
  assert.equal(deriveGame(current).dealer, 0);
  const state = add(current, play(1, 100, [0, 100, 10, 20]));
  assert.deepEqual(state.scores, [0, 110, 10, 20]);
  assert.deepEqual(state.bolts, [0, 0, 0, 0]);
  assert.deepEqual(state.rows.at(-1).boltEvents, [null, null, null, null]);
  assert.equal(state.dealer, 1);
  add(current, adjust([0, 0, -5, 0]));
  assert.equal(deriveGame(current).dealer, 1);
});

test('пропуск сдачи не сбрасывает последовательные болты сдающего', () => {
  const current = createGame([...names, 'Лена'], { boltMode: 'consecutive' });
  add(current, play(2, 100, [0, 0, 100, 20], [false, true, false, false]));
  const state = add(current, play(2, 100, [20, 0, 100, 20]));
  assert.equal(state.bolts[1], 1);
});

test('пересечение порога фиксирует счёт на бочке', () => {
  const current = game();
  add(current, adjust([870, 0, 0]));
  const state = add(current, play(0, 100, [100, 10, 10]));
  assert.equal(state.scores[0], 880);
  assert.deepEqual(state.barrels[0], { attempts: 0 });
  assert.deepEqual(state.rows.at(-1).events[0], [['entry', 1]]);
  assert.equal(state.winner, null);
});

test('порог бочки нельзя перескочить даже при достаточном разовом начислении', () => {
  const state = add(game(), adjust([1000, 0, 0]));
  assert.equal(state.scores[0], 880);
  assert.equal(state.winner, null);
});

test('с бочки выигрывает выполненный заказ, достигающий цели', () => {
  const current = atBarrel();
  const state = add(current, play(0, 120, [120, 10, 10]));
  assert.equal(state.scores[0], 1000);
  assert.equal(state.winner, 0);
  assert.equal(state.barrels[0], null);
});

test('версия 3 сохраняет попытку за выполненный, но недостаточный заказ', () => {
  const current = oldBarrel();
  const state = add(current, play(0, 100, [100, 10, 10]));
  assert.equal(state.scores[0], 880);
  assert.deepEqual(state.barrels[0], { attempts: 1 });
});

test('версия 3 сохраняет штраф бочки только за третий неудачный заказ', () => {
  const current = oldBarrel();
  const first = add(current, play(0, 300, [100, 10, 10]));
  assert.equal(first.scores[0], 880);
  add(current, play(0, 300, [100, 10, 10]));
  const state = add(current, play(0, 300, [100, 10, 10]));
  assert.equal(state.scores[0], 760);
  assert.equal(state.barrels[0], null);
  assert.equal(state.rows.at(-1).deltas[0], -120);
});

test('недобор на бочке сразу снимает 120 без второго штрафа за заказ', () => {
  for (const [bid, points] of [[100, 100], [120, 119], [150, 130], [200, 0]]) {
    const state = add(atBarrel(), play(0, bid, [points, 10, 10]));
    assert.equal(state.scores[0], 760);
    assert.equal(state.barrels[0], null);
    assert.equal(state.bolts[0], points === 0 ? 1 : 0);
    assert.equal(state.rows.at(-1).deltas[0], -120);
    const reason = points < bid ? ['miss', bid, points, 0] : ['short', 120, points];
    assert.deepEqual(state.rows.at(-1).events[0], [reason, ['fall', 1, 1, 120]]);
  }
});

test('роспись на бочке срывает заказчика, защитник на бочке тратит ход', () => {
  const current = game();
  add(current, adjust([880, 880, 0]));
  const state = add(current, rospis(0, 200));
  assert.deepEqual(state.scores, [760, 880, 100]);
  assert.deepEqual(state.barrels, [null, { attempts: 1 }, null]);
  assert.deepEqual(state.bolts, [0, 0, 0]);
  assert.deepEqual(state.rows.at(-1).events[0], [['rospis', 0], ['fall', 1, 1, 120]]);
});

test('на третьем ходу первой бочки можно выиграть, иначе срыв на 120', () => {
  const current = atBarrel();
  add(current, play(1, 100, [10, 100, 10]));
  add(current, adjust([0, 0, 20]));
  const before = add(current, play(2, 100, [10, 10, 100]));
  assert.deepEqual(before.barrels[0], { attempts: 2 });
  assert.deepEqual(before.barrelNumbers, [1, 0, 0]);
  const fallen = add(current, play(1, 100, [10, 100, 10]));
  assert.equal(fallen.scores[0], 760);
  assert.equal(fallen.barrels[0], null);
  assert.deepEqual(fallen.rows.at(-1).events[0], [['fall', 1, 3, 120]]);
  current.rounds.pop();
  assert.deepEqual(deriveGame(current), before);
  const win = add(current, play(0, 120, [120, 10, 10]));
  assert.equal(win.scores[0], 1000);
  assert.equal(win.winner, 0);
  assert.equal(win.barrels[0], null);
  assert.deepEqual(win.rows.at(-1).events[0], [['win', 1, 3]]);
});

test('номера бочек индивидуальны, первые два падения дают по −120, третье обнуляет счёт', () => {
  const current = atBarrel();
  for (let number = 1; number <= 2; number++) {
    const fallen = add(current, play(0, 150, [0, 10, 10]));
    assert.equal(fallen.scores[0], 760);
    assert.equal(fallen.barrels[0], null);
    assert.equal(fallen.bolts[0], number);
    const next = add(current, play(0, 120, [120, 10, 10]));
    assert.equal(next.scores[0], 880);
    assert.equal(next.barrelNumbers[0], number + 1);
    assert.deepEqual(next.barrels[0], { attempts: 0 });
  }
  const before = add(current, adjust([0, 840, 0]));
  assert.deepEqual(before.barrelNumbers, [3, 1, 0]);
  const fallen = add(current, play(0, 120, [0, 10, 10]));
  assert.deepEqual(fallen.scores, [0, 880, 50]);
  assert.deepEqual(fallen.barrels, [null, { attempts: 1 }, null]);
  assert.deepEqual(fallen.rows.at(-1).deltas, [-880, 0, 10]);
  assert.deepEqual(fallen.rows.at(-1).events[0].at(-1), ['zero', 3, 1]);
  assert.deepEqual(fallen.rows.at(-1).boltEvents[0], { count: 3, penalty: 100 });
  assert.equal(fallen.bolts[0], 0);
  const next = add(current, adjust([880, 0, 0]));
  assert.deepEqual(next.barrelNumbers, [1, 1, 0]);
  current.rounds.pop();
  current.rounds.pop();
  assert.deepEqual(deriveGame(current), before);
  const signedOff = add(current, rospis(0, 200));
  assert.equal(signedOff.scores[0], 0);
  assert.equal(signedOff.bolts[0], 2);
  assert.deepEqual(signedOff.rows.at(-1).events[0], [['rospis', 0], ['zero', 3, 1]]);
});

test('вчетвером каждый защитник тратит ход на бочке только в своей активной сдаче', () => {
  const current = createGame([...names, 'Лена']);
  add(current, adjust([880, 880, 0, 0]));
  const first = add(current, play(2, 100, [0, 20, 100, 10]));
  assert.deepEqual(first.barrels.slice(0, 2), [{ attempts: 0 }, { attempts: 1 }]);
  const second = add(current, play(2, 100, [20, 0, 100, 10]));
  assert.deepEqual(second.barrels.slice(0, 2), [{ attempts: 1 }, { attempts: 1 }]);
  add(current, play(3, 100, [20, 20, 0, 100]));
  const last = add(current, play(2, 100, [20, 20, 100, 0]));
  assert.deepEqual(last.scores, [760, 760, 300, 120]);
  assert.deepEqual(last.barrels, [null, null, null, null]);
  assert.deepEqual(last.bolts, [0, 0, 0, 0]);
  assert.equal(last.dealer, 0);
});

test('переход с версии 3 сохраняет старые попытки и применяет новые правила к новым сдачам', () => {
  const old = oldBarrel({ boltPenalty: 120 });
  add(old, { ...play(0, 200, [100, 10, 10]), scoringVersion: 3 });
  const before = add(old, { ...play(1, 100, [20, 100, 0]), scoringVersion: 3 });
  assert.deepEqual(before.barrels[0], { attempts: 1 });
  const current = upgradeBoltRules(old);
  assert.equal(current.scoringVersion, 4);
  assert.equal(old.scoringVersion, 3);
  assert.equal(current.rules.boltPenalty, 120);
  assert.equal(current.rules.barrelAttemptMode, 'everyRound');
  assert.deepEqual(deriveGame(current), before);
  const defense = add(current, { ...play(1, 100, [10, 100, 10]), scoringVersion: 4 });
  assert.deepEqual(defense.barrels[0], { attempts: 2 });
  current.rounds.pop();
  const state = add(current, { ...play(0, 150, [100, 10, 10]), scoringVersion: 4 });
  assert.equal(state.scores[0], 760);
  assert.equal(state.barrels[0], null);
  assert.deepEqual(state.rows.slice(0, -1), before.rows);
  assert.deepEqual(deriveGame(upgradeBoltRules(JSON.parse(JSON.stringify(current)))), state);
});

test('миграция сохраняет расчёт старой сдачи без отдельного номера версии', () => {
  const old = oldBarrel();
  add(old, play(0, 120, [100, 10, 10]));
  const current = upgradeBoltRules(old);
  assert.deepEqual(deriveGame(current).barrels[0], { attempts: 1 });
  assert.equal(old.rounds[1].scoringVersion, undefined);
  const fallen = add(current, play(0, 120, [100, 10, 10]));
  assert.equal(fallen.scores[0], 760);
  assert.deepEqual(fallen.rows.at(-1).events[0].at(-1), ['fall', 1, 2, 120]);
});

test('в режиме заказов защита на бочке не начисляет очки и не расходует попытку', () => {
  const current = atBarrel({ barrelAttemptMode: 'contract' });
  const state = add(current, play(1, 100, [200, 100, 10]));
  assert.equal(state.scores[0], 880);
  assert.equal(state.bolts[0], 0);
  assert.deepEqual(state.barrels[0], { attempts: 0 });
});

test('режим всех сдач расходует попытку у защитника, но не у пропускающего сдающего', () => {
  const current = atBarrel({ barrelAttemptMode: 'everyRound' });
  const state = add(current, play(1, 100, [20, 100, 10]));
  assert.deepEqual(state.barrels[0], { attempts: 1 });
  const four = createGame([...names, 'Лена'], { barrelAttemptMode: 'everyRound' });
  add(four, adjust([880, 0, 0, 0]));
  const sitting = add(four, play(1, 100, [0, 100, 10, 20]));
  assert.deepEqual(sitting.barrels[0], { attempts: 0 });
});

test('автоматический штраф болтов снимает игрока с бочки', () => {
  const current = atBarrel({ boltEvery: 1 });
  const state = add(current, play(1, 100, [0, 100, 20]));
  assert.equal(state.scores[0], 780);
  assert.equal(state.barrels[0], null);
});

test('ровно 555 обнуляет счёт, а при перескоке и −555 очки сохраняются', () => {
  const current = game();
  add(current, adjust([455, 550, -565]));
  const state = add(current, play(0, 100, [100, 10, 10]));
  assert.deepEqual(state.scores, [0, 560, -555]);
  assert.deepEqual(state.rows[1].deltas, [-455, 10, 10]);
  assert.deepEqual(state.rows[1].resets, [0]);
  assert.ok(state.rows[1].notes.some(note => note.includes('Артём') && note.includes('555')));
  current.rounds.pop();
  assert.deepEqual(deriveGame(current).scores, [455, 550, -565]);
});

test('корректировка до 555 сбрасывает очки до проверки победы', () => {
  const current = game({ barrelEnabled: false, target: 555 });
  add(current, adjust([550, 525, 10]));
  const state = add(current, adjust([5, 30, 0]));
  assert.deepEqual(state.scores, [0, 0, 10]);
  assert.deepEqual(state.rows[1].deltas, [-550, -525, 0]);
  assert.deepEqual(state.rows[1].resets, [0, 1]);
  assert.equal(state.winner, null);
});

test('сброс при 555 учитывает итог после штрафа за болты', () => {
  const current = game({ boltEvery: 1 });
  add(current, adjust([655, 655, 0]));
  const state = add(current, play(0, 100, [0, 0, 120]));
  assert.deepEqual(state.scores, [455, 0, 120]);
});

test('роспись заказа 200 списывает 200 и даёт по 100 каждому защитнику', () => {
  const current = game();
  assert.equal(Object.hasOwn(current.rules, 'rospisReward'), false);
  const state = add(current, rospis(1, 200));
  assert.deepEqual(state.scores, [100, -200, 100]);
  assert.deepEqual(state.rows[0].events[1], [['rospis', 200]]);
});

test('роспись делит нечётный заказ точно, независимо от округления защиты', () => {
  const current = game({ rounding: 10 });
  assert.deepEqual(add(current, rospis(0, 105)).scores, [-105, 52.5, 52.5]);
  assert.deepEqual(add(current, rospis(0, 115)).scores, [-220, 110, 110]);
});

test('вчетвером при росписи по половине заказа получают только активные защитники', () => {
  const current = createGame([...names, 'Лена']);
  const state = add(current, rospis(1, 140));
  assert.deepEqual(state.scores, [0, -140, 70, 70]);
  assert.equal(state.dealer, 1);
});

test('исправление заказа пересчитывает роспись, сброс при 555 и следующие сдачи', () => {
  const current = game();
  add(current, adjust([455, 0, 0]));
  add(current, rospis(1, 200));
  assert.deepEqual(add(current, play(0, 100, [100, 10, 10])).scores, [100, -190, 110]);
  current.rounds[1].bid = 180;
  const state = deriveGame(current);
  assert.deepEqual(state.rows[1].scores, [545, -180, 90]);
  assert.deepEqual(state.rows[1].resets, []);
  assert.deepEqual(state.scores, [645, -170, 100]);
});

test('старые записи сохраняют прежний счёт, новая роспись применяет оба новых правила', () => {
  const current = game();
  delete current.scoringVersion;
  current.rules.rospisReward = 50;
  add(current, adjust([505, 405, 0]));
  const previous = add(current, rospis(2, 200));
  assert.deepEqual(previous.scores, [555, 455, -200]);
  const firstNew = add(current, { ...adjust([0, 0, 5]), scoringVersion: 2 });
  assert.deepEqual(firstNew.scores, [555, 455, -195]);
  const state = add(current, { ...rospis(0, 200), scoringVersion: 2 });
  assert.deepEqual(state.scores, [355, 0, -95]);
  assert.deepEqual(state.rows[1].scores, previous.scores);
  assert.deepEqual(deriveGame(JSON.parse(JSON.stringify(current))).scores, state.scores);
});

test('версия 3 сохраняет попытку при росписи на бочке и серию болтов', () => {
  const current = oldBarrel({ boltMode: 'consecutive' });
  add(current, play(1, 100, [0, 100, 10], [true, false, false]));
  const state = add(current, rospis(0, 200));
  assert.deepEqual(state.scores, [880, 200, 110]);
  assert.deepEqual(state.barrels[0], { attempts: 1 });
  assert.equal(state.bolts[0], 1);
});

test('версия 3 сохраняет счёт и попытки защитника при росписи', () => {
  const state = add(oldBarrel(), rospis(2, 200));
  assert.deepEqual(state.scores, [880, 100, -200]);
  assert.deepEqual(state.barrels[0], { attempts: 0 });
});

test('отрицательная корректировка снимает с бочки, достаточная положительная завершает партию', () => {
  const current = atBarrel();
  add(current, play(1, 100, [10, 100, 10]));
  let state = add(current, adjust([-10, 0, 0]));
  assert.equal(state.scores[0], 870);
  assert.equal(state.barrels[0], null);
  assert.deepEqual(state.rows.at(-1).events[0], [['adjust', -10], ['editOff', 1, 2]]);
  state = add(current, adjust([10, 0, 0]));
  assert.equal(state.scores[0], 880);
  assert.deepEqual(state.barrels[0], { attempts: 0 });
  state = add(current, adjust([120, 0, 0]));
  assert.equal(state.winner, 0);
});

test('положительная корректировка меньше остатка до цели не сдвигает счёт на бочке', () => {
  const current = atBarrel();
  const state = add(current, adjust([20, 0, 0]));
  assert.equal(state.scores[0], 880);
  assert.deepEqual(state.barrels[0], { attempts: 0 });
});

test('с отключённой бочкой победа определяется итоговым счётом', () => {
  const current = game({ barrelEnabled: false });
  add(current, adjust([950, 970, 0]));
  const state = add(current, play(0, 100, [100, 100, 0]));
  assert.equal(state.winner, 1);
  assert.deepEqual(state.scores, [1050, 1070, 0]);
});

test('при ничьей результат содержит всех лидеров, представителем служит заказчик', () => {
  const current = game({ barrelEnabled: false });
  add(current, adjust([950, 950, 0]));
  const state = add(current, play(1, 100, [100, 100, 0]));
  assert.deepEqual(state.winners, [0, 1]);
  assert.equal(state.winner, 1);
});

test('лишнее поле заказчика в корректировке не влияет на представителя ничьей', () => {
  const state = add(game({ barrelEnabled: false }), { ...adjust([1000, 1000, 0]), contractor: 1 });
  assert.deepEqual(state.winners, [0, 1]);
  assert.equal(state.winner, 0);
});

test('deriveGame не мутирует журнал и не отдаёт наружу общие массивы', () => {
  const current = atBarrel();
  add(current, play(1, 100, [10, 100, 10]));
  const before = JSON.stringify(current);
  Object.freeze(current.players);
  Object.freeze(current.rules);
  for (const round of current.rounds) {
    if (round.points) Object.freeze(round.points);
    if (round.adjustments) Object.freeze(round.adjustments);
    Object.freeze(round);
  }
  Object.freeze(current.rounds);
  Object.freeze(current);
  const state = deriveGame(current);
  state.rows[0].round.adjustments[0] = 99;
  state.rows[1].barrels[0].attempts = 99;
  assert.equal(JSON.stringify(current), before);
  assert.deepEqual(deriveGame(current).barrels[0], { attempts: 1 });
});

test('отмена записи полностью восстанавливает счёт, болты и очередь', () => {
  const current = game({ boltEvery: 1 });
  add(current, play(0, 100, [100, 0, 20], [false, true, false]));
  current.rounds.pop();
  const state = deriveGame(current);
  assert.deepEqual(state.scores, [0, 0, 0]);
  assert.deepEqual(state.bolts, [0, 0, 0]);
  assert.equal(state.dealer, 0);
  assert.equal(state.rows.length, 0);
});

test('невалидный заказ, очки, отметки и нарушенная очередь отклоняются', () => {
  const current = game();
  const base = { id: 'check', dealer: 0, ...play(0, 100, [100, 0, 20]) };
  for (const patch of [
    { bid: 99 }, { bid: 101 }, { bid: 605 }, { contractor: 3 }, { dealer: 1 },
    { bid: '100' }, { contractor: '0' }, { dealer: '0' },
    { points: [100, -1, 20] }, { points: [100, 0.5, 20] }, { points: [100, 0] },
    { points: ['100', 0, 20] },
    { noTricks: [true, false, false] }, { noTricks: [false, 0, false] }, { noTricks: null },
    { note: 'x'.repeat(201) }, { type: 'unknown' }, { id: '' }, { scoringVersion: 5 },
  ]) assert.ok(validateRound(current, { ...base, ...patch }).length > 0, JSON.stringify(patch));
});

test('к четырём обычным марьяжам можно добавить тузовый, общий максимум 600', () => {
  const current = game();
  const base = { id: 'maximum', dealer: 0, ...play(0, 200, [200, 100, 100]) };
  assert.deepEqual(validateRound(current, base), []);
  assert.deepEqual(validateRound(current, { ...base, aces: 0 }), []);
  assert.deepEqual(validateRound(current, { ...base, bid: 600, points: [600, 0, 0] }), []);
  assert.deepEqual(validateRound(current, { ...base, bid: 405, points: [410, 10, 0] }), []);
  for (const patch of [{ points: [401, 100, 100] }, { aces: 0, points: [201, 100, 100] }, { points: [601, 0, 0] }]) {
    assert.ok(validateRound(current, { ...base, ...patch }).some(error => error.includes('600')));
  }
  // Не требуем ровно 120: введённые очки могут включать объявления.
  assert.deepEqual(validateRound(current, { ...base, bid: 100, points: [100, 60, 40] }), []);
});

test('быстрый выбор даёт плюс или минус заказа, без вымышленных очков и болта', () => {
  const current = game();
  add(current, play(1, 100, [0, 100, 20]));
  for (const taken of [false, true]) {
    const state = add(current, { ...play(0, 200, [null, 11, 24]), taken });
    const row = state.rows.at(-1);
    assert.deepEqual(row.deltas, [taken ? 200 : -200, 10, 25]);
    assert.equal(row.round.points[0], null);
    assert.equal(row.events[0].length, 0);
    assert.equal(state.bolts[0], 1);
    assert.equal(state.dealer, state.roundCount % 3);
    assert.deepEqual(deriveGame(JSON.parse(JSON.stringify(current))), state);
  }
  const state = add(current, play(0, 200, [0, 70, 50]));
  assert.equal(state.scores[0], -200);
  assert.equal(state.bolts[0], 2);
});

test('быстрый выбор не допускает противоречивых результатов или пустых полей защиты', () => {
  const current = game();
  const base = { id: 'fast', dealer: 0, ...play(1, 200, [50, null, 70]), taken: false };
  assert.deepEqual(validateRound(current, base), []);
  for (const patch of [
    { taken: undefined }, { taken: 'false' }, { taken: 0 }, { taken: null },
    { points: [50, 0, 70] }, { points: [50, 175, 70] }, { points: [null, null, 120] },
    { aces: 1 }, { aces: '1' }, { aces: 3 }, { aces: -1 }, { aces: null },
    { taken: true, bid: 500 }, { taken: true, bid: 300, aces: 2 },
    { type: 'rospis' }, { type: 'adjust', adjustments: [0, 0, 0] }, { type: 'rospis', taken: undefined, aces: 0 },
  ]) assert.ok(validateRound(current, { ...base, ...patch }).length, JSON.stringify(patch));
});

test('четыре туза участвуют в проверке заказа один раз, включая пересчёт, отмену и импорт', () => {
  const current = game();
  const values = { ...play(0, 250, [70, 24, 26]), aces: 0 };
  const result = add(current, values);
  assert.equal(dealPoints(values, 0), 270);
  assert.deepEqual(result.scores, [250, 25, 25]);
  assert.equal(result.rows[0].round.points[0], 70);
  assert.deepEqual(deriveGame(JSON.parse(JSON.stringify(current))), result);
  current.rounds[0].bid = 300;
  assert.deepEqual(deriveGame(current).rows[0].events[0], [['miss', 300, 270, 300]]);
  current.rounds[0].aces = 1;
  assert.deepEqual(deriveGame(current).scores, [-300, 225, 25]);
  current.rounds.pop();
  assert.deepEqual(deriveGame(current).scores, [0, 0, 0]);
});

test('тузовый марьяж у защитника, быстрый заказ и настоящий ноль различаются', () => {
  const current = game();
  const state = add(current, { ...play(1, 200, [0, null, 0]), taken: true, aces: 0 });
  assert.deepEqual(state.scores, [200, 200, 0]);
  assert.deepEqual(state.bolts, [0, 0, 1]);
  const made = add(current, { ...play(1, 250, [30, null, 25]), taken: true, aces: 1 });
  assert.deepEqual(made.rows.at(-1).deltas, [30, 250, 25]);
  const missed = add(current, { ...play(1, 300, [10, null, 20]), taken: false, aces: 1 });
  assert.equal(missed.rows.at(-1).deltas[1], -300);
  assert.equal(missed.bolts[1], 0);
  assert.deepEqual(add(game(), rospis(1, 450)).scores, [225, -450, 225]);
});

test('быстрый результат сохраняет правила бочки, болтов и самосвала', () => {
  const current = atBarrel();
  for (const n of [1, 2, 3]) {
    const state = add(current, { ...play(0, 200, [null, 10, 10]), taken: false });
    assert.equal(state.scores[0], n === 3 ? 0 : 760);
    assert.equal(state.bolts[0], 0);
    assert.equal(state.barrelFalls[0], n);
    assert.equal(state.barrels[0], null);
    if (n < 3) add(current, adjust([120, 0, 0]));
  }
  assert.equal(add(atBarrel(), { ...play(0, 120, [null, 10, 10]), taken: true }).winner, 0);
  assert.equal(add(atBarrel(), { ...play(0, 250, [60, 30, 30]), aces: 0 }).winner, 0);
  const reset = game();
  add(reset, adjust([355, 355, 755]));
  const state = add(reset, { ...play(0, 200, [null, 0, 0]), taken: true, aces: 1 });
  assert.deepEqual(state.rows.at(-1).resets, [0, 1]);
  assert.deepEqual(state.scores, [0, 0, 755]);
  assert.deepEqual(state.bolts, [0, 0, 1]);
});

test('вчетвером четыре туза доступны только играющим, сдающий пропускает', () => {
  const current = createGame([...names, 'Лена']);
  const base = { id: 'quick4', dealer: 0, ...play(1, 250, [0, null, 20, 15]), taken: false };
  assert.ok(validateRound(current, { ...base, aces: 0 }).length);
  const state = add(current, { ...base, aces: 2 });
  assert.deepEqual(state.scores, [0, -250, 220, 15]);
  assert.deepEqual(state.bolts, [0, 0, 0, 0]);
});

test('сдающему вчетвером запрещено заказывать, получать очки или болт', () => {
  const current = createGame([...names, 'Лена']);
  const base = { id: 'check', dealer: 0, ...play(1, 100, [0, 100, 10, 20]) };
  assert.ok(validateRound(current, { ...base, contractor: 0 }).length);
  assert.ok(validateRound(current, { ...base, points: [5, 100, 10, 20] }).length);
  assert.ok(validateRound(current, { ...base, noTricks: [true, false, false, false] }).length);
});

test('невалидные имена, настройки, типы данных и большие журналы не импортируются', () => {
  const valid = game();
  for (const invalid of [
    null, [], {}, { ...valid, players: ['А', 'А', 'Б'] },
    { ...valid, players: ['А', 'а', 'Б'] }, { ...valid, players: ['А', 'Б'] },
    { ...valid, rules: { ...valid.rules, barrelAt: 1000 } },
    { ...valid, rules: { ...valid.rules, rounding: 3 } },
    { ...valid, rules: { ...valid.rules, boltEvery: 0 } },
    { ...valid, legacyBoltPenalty: -1 }, { ...valid, legacyBarrelMode: 'invalid' }, { ...valid, scoringVersion: 5 },
    { ...valid, rules: { ...valid.rules, rospisReward: -1 } },
    { ...valid, rounds: Array(5001).fill({}) },
    { ...valid, createdAt: 'не дата' },
  ]) assert.ok(validateGame(invalid).length > 0);
  assert.throws(() => createGame(['А', 'а', 'Б']));
  assert.throws(() => createGame(names, null));
});

test('дублирующиеся идентификаторы записей отклоняются', () => {
  const current = game();
  add(current, play(0, 100, [100, 10, 10]));
  const duplicate = { ...current.rounds[0], dealer: 1 };
  assert.ok(validateRound(current, duplicate).some(error => error.includes('повтор')));
});

test('после победы нельзя добавлять и импортировать новые записи', () => {
  const current = atBarrel();
  add(current, play(0, 120, [120, 10, 10]));
  const next = { id: 'after-win', ...adjust([1, 0, 0]) };
  assert.ok(validateRound(current, next).length);
  current.rounds.push(next);
  assert.ok(validateGame(current).some(error => error.includes('завершения')));
  assert.throws(() => deriveGame(current), /завершения/);
});
