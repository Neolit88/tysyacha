/**
 * Scorekeeper for a configurable household variant of Thousand.
 * All state is rebuilt from the journal; no function mutates its arguments.
 */
export const SCORING_VERSION = 4;
export const ACE_BONUS = 200;
export const MAX_DEAL = 120 + 100 + 80 + 60 + 40 + ACE_BONUS;
export const DEFAULT_RULES = Object.freeze({
  target: 1000,
  rounding: 5,
  barrelEnabled: true,
  barrelAt: 880,
  barrelAttempts: 3,
  barrelPenalty: 120,
  barrelAttemptMode: 'everyRound',
  boltsEnabled: true,
  boltEvery: 3,
  boltPenalty: 100,
  boltMode: 'cumulative',
});

const MAX_ROUNDS = 5000;
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const isInt = (value, min, max) => Number.isInteger(value) && value >= min && value <= max;
const isIndex = (value, length) => isInt(value, 0, length - 1);
const validId = value => typeof value === 'string' && value.trim().length > 0 && value.length <= 100;

function rulesErrors(rules) {
  if (!isRecord(rules)) return ['Не найдены настройки правил.'];
  const errors = [];
  if (!isInt(rules.target, 100, 10000)) errors.push('Цель должна быть целым числом от 100 до 10000.');
  if (![1, 5, 10].includes(rules.rounding)) errors.push('Округление должно быть равно 1, 5 или 10.');
  if (typeof rules.barrelEnabled !== 'boolean') errors.push('Некорректная настройка бочки.');
  if (!isInt(rules.barrelAt, 1, 9999)) errors.push('Порог бочки должен быть от 1 до 9999.');
  if (rules.barrelEnabled && rules.barrelAt >= rules.target) errors.push('Порог бочки должен быть меньше цели.');
  if (!isInt(rules.barrelAttempts, 1, 20)) errors.push('Количество попыток на бочке должно быть от 1 до 20.');
  if (!isInt(rules.barrelPenalty, 0, 1000)) errors.push('Штраф за бочку должен быть от 0 до 1000.');
  if (!['contract', 'everyRound'].includes(rules.barrelAttemptMode)) errors.push('Неизвестный режим попыток на бочке.');
  if (typeof rules.boltsEnabled !== 'boolean') errors.push('Некорректная настройка болтов.');
  if (!isInt(rules.boltEvery, 1, 20)) errors.push('Период штрафа за болты должен быть от 1 до 20.');
  if (!isInt(rules.boltPenalty, 0, 1000)) errors.push('Штраф за болты должен быть от 0 до 1000.');
  if (!['cumulative', 'consecutive'].includes(rules.boltMode)) errors.push('Неизвестный режим болтов.');
  // Old saves used a fixed reward. Keep their recorded scores when replaying the journal.
  if (rules.rospisReward !== undefined && !isInt(rules.rospisReward, 0, 400)) errors.push('Очки защитникам при росписи должны быть от 0 до 400.');
  return errors;
}

function gameShapeErrors(game) {
  if (!isRecord(game)) return ['Не удалось прочитать партию.'];
  const errors = [];
  if (game.scoringVersion !== undefined && ![3, SCORING_VERSION].includes(game.scoringVersion)) errors.push('Неизвестная версия правил партии.');
  if (game.legacyBarrelMode !== undefined && !['contract', 'everyRound'].includes(game.legacyBarrelMode)) errors.push('Неизвестный прежний режим бочки.');
  if (game.legacyBoltPenalty !== undefined && !isInt(game.legacyBoltPenalty, 0, 1000)) errors.push('Некорректный прежний штраф за болты.');
  if (!validId(game.id)) errors.push('Некорректный идентификатор партии.');
  if (typeof game.createdAt !== 'string' || !Number.isFinite(Date.parse(game.createdAt))) {
    errors.push('Некорректная дата партии.');
  }
  if (!Array.isArray(game.players) || ![3, 4].includes(game.players.length)) {
    errors.push('В партии должно быть три или четыре игрока.');
  } else {
    if (game.players.some(name => typeof name !== 'string' || name.trim().length === 0 || name.length > 24)) {
      errors.push('Имя каждого игрока должно содержать от 1 до 24 символов.');
    } else {
      const uniqueNames = new Set(game.players.map(name => name.trim().normalize('NFKC').toLocaleLowerCase('ru')));
      if (uniqueNames.size !== game.players.length) errors.push('Имена игроков должны отличаться.');
    }
  }
  errors.push(...rulesErrors(game.rules));
  if (!Array.isArray(game.rounds) || game.rounds.length > MAX_ROUNDS) {
    errors.push(`В журнале может быть не более ${MAX_ROUNDS} записей.`);
  }
  return errors;
}

// A quick result has no measured score. Zero is reserved for an actual bolt.
// Store the entered points separately so editing/replaying never adds the aces twice.
export function dealPoints(round, index) {
  const raw = round.points[index];
  return raw === null ? null : raw + (round.aces === index ? ACE_BONUS : 0);
}

function minimumPoints(round, index) {
  const points = dealPoints(round, index);
  if (points !== null) return points;
  return Math.max(round.taken ? round.bid : 0, round.aces === index ? ACE_BONUS : 0);
}

function roundShapeErrors(game, round, dealer, usedIds) {
  if (!isRecord(round)) return ['Некорректная запись сдачи.'];
  const errors = [];
  const count = game.players.length;
  if (round.scoringVersion !== undefined && ![2, 3, SCORING_VERSION].includes(round.scoringVersion)) errors.push('Неизвестная версия правил сдачи.');
  if (!validId(round.id)) errors.push('Некорректный идентификатор записи.');
  else if (usedIds.has(round.id)) errors.push('Идентификаторы записей не должны повторяться.');
  if (round.note !== undefined && (typeof round.note !== 'string' || round.note.length > 200)) {
    errors.push('Комментарий должен содержать не более 200 символов.');
  }
  if (!['play', 'rospis', 'adjust'].includes(round.type)) {
    errors.push('Неизвестный тип записи.');
    return errors;
  }
  if (round.type !== 'play' && (round.taken !== undefined || round.aces !== undefined)) {
    errors.push('Результат заказа и тузовый марьяж можно отметить только в сыгранной сдаче.');
  }
  if (round.type === 'adjust') {
    if (!Array.isArray(round.adjustments) || round.adjustments.length !== count ||
      round.adjustments.some(value => !isInt(value, -1000, 1000))) {
      errors.push('Для каждого игрока укажите целую корректировку от −1000 до 1000.');
    }
    if (round.adjustBolts !== undefined && (!Array.isArray(round.adjustBolts) || round.adjustBolts.length !== count ||
      round.adjustBolts.some((flag, i) => typeof flag !== 'boolean' || (flag && round.adjustments?.[i] !== 0)))) {
      errors.push('Болт в корректировке можно поставить только вместо нуля.');
    }
    return errors;
  }
  if (!isIndex(round.dealer, count) || round.dealer !== dealer) {
    errors.push('Сдающий не соответствует очереди в партии.');
  }
  if (!isIndex(round.contractor, count)) errors.push('Выберите игрока, который сделал заказ.');
  else if (count === 4 && round.contractor === dealer) errors.push('При игре вчетвером сдающий пропускает сдачу и не может заказывать.');
  if (!isInt(round.bid, 100, MAX_DEAL) || round.bid % 5 !== 0) {
    errors.push(`Заказ должен быть от 100 до ${MAX_DEAL} с шагом 5.`);
  }
  if (round.type === 'play') {
    const quick = typeof round.taken === 'boolean';
    if (round.taken !== undefined && !quick) errors.push('Выберите «Взял» или «Не взял».');
    if (round.aces !== undefined && (!isIndex(round.aces, count) || (count === 4 && round.aces === dealer))) {
      errors.push('Тузовый марьяж может объявить только участник сдачи.');
    }
    if (round.taken === false && round.aces === round.contractor && round.bid <= ACE_BONUS) {
      errors.push('Тузовый марьяж уже покрывает заказ. Выберите «Взял» или проверьте марьяж.');
    }
    if (!Array.isArray(round.points) || round.points.length !== count ||
      round.points.some((value, i) => quick && i === round.contractor ? value !== null : !isInt(value, 0, MAX_DEAL))) {
      errors.push(`Укажите очки от 0 до ${MAX_DEAL}. Для заказчика можно выбрать «Взял» или «Не взял».`);
    } else if (round.points.reduce((sum, _, i) => sum + minimumPoints(round, i), 0) > MAX_DEAL) {
      errors.push(`Сумма за сдачу с марьяжами не может превышать ${MAX_DEAL}. Проверьте, не учтены ли четыре туза дважды.`);
    }
    const flags = round.noTricks === undefined ? Array(count).fill(false) : round.noTricks;
    if (!Array.isArray(flags) || flags.length !== count || flags.some(value => typeof value !== 'boolean')) {
      errors.push('Некорректные отметки «Без взяток».');
    } else if (Array.isArray(round.points) && round.points.length === count) {
      flags.forEach((flag, index) => {
        if (flag && (round.points[index] !== 0 || round.aces === index)) errors.push(`У ${game.players[index]} есть очки: отметка «Без взяток» невозможна.`);
      });
    }
    if (count === 4) {
      if (Array.isArray(round.points) && round.points[dealer] !== 0) errors.push('У пропускающего сдающего должно быть 0 очков.');
      if (Array.isArray(flags) && flags[dealer]) errors.push('Пропускающему сдающему болт не начисляется.');
    }
  }
  return errors;
}

function initialState(count) {
  return {
    scores: Array(count).fill(0),
    bolts: Array(count).fill(0),
    barrels: Array(count).fill(null),
    barrelNumbers: Array(count).fill(0),
    barrelFalls: Array(count).fill(0),
    rows: [],
    winner: null,
    winners: [],
    dealer: 0,
    roundCount: 0,
  };
}

function copyRound(round) {
  const copy = { ...round };
  for (const key of ['points', 'noTricks', 'adjustments', 'adjustBolts']) {
    if (Array.isArray(round[key])) copy[key] = round[key].slice();
  }
  return copy;
}

function enterBarrel(game, state, index, events) {
  if (game.rules.barrelEnabled && state.barrels[index] === null && state.scores[index] >= game.rules.barrelAt) {
    state.scores[index] = game.rules.barrelAt;
    state.barrels[index] = { attempts: 0 };
    const number = state.barrelFalls[index] % 3 + 1;
    state.barrelNumbers[index] = number;
    events.push(['entry', number]);
  }
}

// Turns on this barrel and falls over the entire game are independent counters.
function playBarrel(game, round, state, index, events, modern, fulfilled) {
  const { rules } = game;
  const barrel = state.barrels[index];
  const number = state.barrelNumbers[index];
  const own = round.contractor === index;
  const mode = modern ? rules.barrelAttemptMode : game.legacyBarrelMode ?? rules.barrelAttemptMode;
  if (!own && mode !== 'everyRound') {
    events.push(['wait', number, barrel.attempts + 1]);
    return;
  }
  const turn = ++barrel.attempts;
  const needed = rules.target - state.scores[index];
  if (own && fulfilled && round.bid >= needed) {
    state.scores[index] += round.bid;
    state.barrels[index] = null;
    events.push(['win', number, turn]);
    return;
  }
  const points = own && round.type === 'play' ? dealPoints(round, index) : null;
  const belowTarget = own && fulfilled && minimumPoints(round, index) < needed;
  if (own) {
    if (round.type === 'rospis') events.push(['rospis', 0]);
    else if (fulfilled) events.push(['short', needed, minimumPoints(round, index)]);
    else if (points !== null) events.push(['miss', round.bid, points, 0]);
  }
  const failed = own && (!fulfilled || belowTarget);
  if (turn < rules.barrelAttempts && !(modern && failed)) {
    events.push(['turn', number, turn]);
    return;
  }
  state.barrels[index] = null;
  state.barrelFalls[index]++;
  if (modern && number === 3) {
    events.push(['zero', number, turn]);
  } else {
    state.scores[index] -= rules.barrelPenalty;
    events.push(['fall', number, turn, rules.barrelPenalty]);
  }
}

function applyRound(game, round, state) {
  const { rules, players } = game;
  const legacy = rules.rospisReward !== undefined && round.scoringVersion === undefined;
  const manualBolts = legacy || round.scoringVersion === 2;
  const modern = !legacy && (round.scoringVersion ?? game.scoringVersion) === SCORING_VERSION;
  const boltEvents = Array(players.length).fill(null);
  const events = players.map(() => []);
  const before = state.scores.slice();
  const notes = [];
  if (round.note) notes.push(round.note);
  const isSittingOut = index => players.length === 4 && index === state.dealer;

  function awardBolt(index) {
    const name = players[index];
    const reasons = events[index];
    const count = ++state.bolts[index];
    const amount = manualBolts ? game.legacyBoltPenalty ?? rules.boltPenalty : rules.boltPenalty;
    const penalty = count >= rules.boltEvery ? amount : null;
    boltEvents[index] = { count, penalty };
    if (penalty !== null) {
      state.bolts[index] = 0;
      state.scores[index] -= penalty;
      notes.push(`${name}: болт ${count} из ${rules.boltEvery}, штраф −${penalty}. Счётчик обнулён.`);
      if (state.barrels[index] !== null && state.scores[index] < rules.barrelAt) {
        const number = state.barrelNumbers[index];
        const turn = round.type === 'adjust' ? state.barrels[index].attempts + 1 : Math.max(1, state.barrels[index].attempts);
        reasons.push(['fine', number, turn]);
        state.barrelFalls[index]++;
        if (modern && number === 3) reasons.push(['zero', number, turn]);
        state.barrels[index] = null;
      }
    } else {
      notes.push(`${name}: болт ${count} из ${rules.boltEvery}.`);
    }
  }

  if (round.type === 'adjust') {
    round.adjustments.forEach((delta, index) => {
      // Old corrections used zero in all untouched fields. Only explicit flags are bolts.
      if (delta === 0) {
        if (rules.boltsEnabled && round.adjustBolts?.[index]) awardBolt(index);
        return;
      }
      events[index].push(['adjust', delta]);
      const barrel = state.barrels[index];
      state.scores[index] += delta;
      if (barrel) {
        if (state.scores[index] < rules.barrelAt) {
          state.barrels[index] = null;
          events[index].push(['editOff', state.barrelNumbers[index], barrel.attempts + 1]);
        } else if (state.scores[index] >= rules.target) {
          state.barrels[index] = null;
        } else {
          state.scores[index] = rules.barrelAt;
          events[index].push(['wait', state.barrelNumbers[index], barrel.attempts + 1]);
        }
      } else {
        enterBarrel(game, state, index, events[index]);
      }
    });
  } else {
    const fulfilled = round.type === 'play' && (round.taken ?? (dealPoints(round, round.contractor) >= round.bid));
    players.forEach((_, index) => {
      if (isSittingOut(index)) return;
      const isContractor = index === round.contractor;
      const reasons = events[index];
      const points = round.type === 'play' ? dealPoints(round, index) : null;
      if (state.barrels[index]) {
        playBarrel(game, round, state, index, reasons, modern, fulfilled);
      } else {
        let delta;
        if (round.type === 'rospis') {
          delta = isContractor ? -round.bid : (legacy ? rules.rospisReward : round.bid / 2);
          if (isContractor) reasons.push(['rospis', round.bid]);
        } else if (isContractor) {
          delta = fulfilled ? round.bid : -round.bid;
          if (!fulfilled && points !== null) reasons.push(['miss', round.bid, points, round.bid]);
        } else {
          delta = Math.round(points / rules.rounding) * rules.rounding;
          if (delta === 0 && points) reasons.push(['roundZero', points]);
        }
        state.scores[index] += delta;
        enterBarrel(game, state, index, reasons);
      }

      if (round.type === 'play' && rules.boltsEnabled) {
        // Check raw points. Rounding, the barrel and penalties can all produce zero deltas.
        if (manualBolts ? round.noTricks?.[index] : points === 0) {
          awardBolt(index);
        } else if (rules.boltMode === 'consecutive') {
          if (state.bolts[index]) reasons.push(['clear', state.bolts[index]]);
          state.bolts[index] = 0;
        }
      }
    });
    state.roundCount += 1;
    state.dealer = state.roundCount % players.length;
  }

  // A third fall always ends at zero, even if a bolt was also charged.
  events.forEach((reasons, i) => {
    if (reasons.some(([kind]) => kind === 'zero')) state.scores[i] = 0;
  });
  // Check the final score, including penalties, before determining the winner.
  const resets = [];
  if (!legacy) {
    state.scores.forEach((score, index) => {
      if (score !== 555 || before[index] === 555) return;
      state.scores[index] = 0;
      state.barrels[index] = null;
      resets.push(index);
      notes.push(`${players[index]} набирает ровно 555 очков. Счёт сброшен до нуля.`);
    });
  }
  const highest = Math.max(...state.scores);
  if (highest >= rules.target) {
    state.winners = state.scores.map((score, index) => score === highest ? index : -1).filter(index => index !== -1);
    state.winner = round.type !== 'adjust' && state.winners.includes(round.contractor) ? round.contractor : state.winners[0];
  }
  state.rows.push({
    id: round.id,
    index: state.rows.length + 1,
    type: round.type,
    deltas: state.scores.map((score, index) => score - before[index]),
    scores: state.scores.slice(),
    bolts: state.bolts.slice(),
    boltEvents,
    events,
    barrels: state.barrels.map(barrel => barrel ? { ...barrel } : null),
    resets,
    notes,
    round: copyRound(round),
  });
}

function replay(game) {
  const errors = gameShapeErrors(game);
  if (errors.length) return { errors, state: null };
  const state = initialState(game.players.length);
  const usedIds = new Set();
  for (const [index, round] of game.rounds.entries()) {
    if (state.winner !== null) {
      return { errors: [`Запись ${index + 1}: после завершения партии нельзя добавлять новые записи.`], state };
    }
    const roundErrors = roundShapeErrors(game, round, state.dealer, usedIds);
    if (roundErrors.length) return { errors: roundErrors.map(error => `Запись ${index + 1}: ${error}`), state };
    usedIds.add(round.id);
    applyRound(game, round, state);
  }
  return { errors: [], state, usedIds };
}

// Upgrade validated saves once. Preserve the old penalty for replay and never
// mistake a deliberately selected 120 in a new game for the previous default.
export function upgradeBoltRules(game) {
  if (game.scoringVersion === SCORING_VERSION) return game;
  const updated = {
    ...game,
    scoringVersion: SCORING_VERSION,
    legacyBarrelMode: game.rules.barrelAttemptMode,
    rules: { ...game.rules, barrelAttemptMode: DEFAULT_RULES.barrelAttemptMode },
    rounds: game.rounds.map(round => round.scoringVersion === undefined && game.rules.rospisReward === undefined
      ? { ...round, scoringVersion: 3 } : round),
  };
  if (game.scoringVersion === undefined && game.rules.boltPenalty === 120) {
    updated.legacyBoltPenalty = game.rules.boltPenalty;
    updated.rules.boltPenalty = DEFAULT_RULES.boltPenalty;
  }
  return updated;
}

export function createGame(names, rules = {}) {
  const game = {
    scoringVersion: SCORING_VERSION,
    id: globalThis.crypto?.randomUUID?.() ?? `game-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    createdAt: new Date().toISOString(),
    players: Array.isArray(names) ? names.map(name => typeof name === 'string' ? name.trim() : name) : names,
    rules: { ...DEFAULT_RULES, ...(isRecord(rules) ? rules : {}) },
    rounds: [],
  };
  const errors = gameShapeErrors(game);
  if (!isRecord(rules)) errors.push('Настройки правил должны быть объектом.');
  if (errors.length) throw new Error(errors.join('\n'));
  return game;
}

export function deriveGame(game) {
  const { errors, state } = replay(game);
  if (errors.length) throw new Error(errors.join('\n'));
  return state;
}

export function validateRound(game, round) {
  const { errors, state, usedIds } = replay(game);
  if (errors.length) return errors;
  if (state.winner !== null) return ['Партия уже завершена. Отмените последнюю запись, чтобы исправить результат.'];
  if (game.rounds.length >= MAX_ROUNDS) return [`В журнале может быть не более ${MAX_ROUNDS} записей.`];
  return roundShapeErrors(game, round, state.dealer, usedIds);
}

export function validateGame(game) {
  return replay(game).errors;
}
