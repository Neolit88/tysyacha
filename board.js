// Shared by the scorekeeper and the read-only spectator page.
export const SUITS = ['♠', '♥', '♣', '♦'];
export const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
export const fmt = value => Number(value).toLocaleString('ru-RU');
export const signed = value => value > 0 ? `+${fmt(value)}` : value < 0 ? `−${fmt(Math.abs(value))}` : '0';

export const boltIcon = `<svg class="bolt-icon" viewBox="0 0 36 36" aria-hidden="true">
  <g transform="rotate(36 18 18)" stroke-linejoin="round" stroke-linecap="round">
    <path d="M13 11h10v20l-2 2h-6l-2-2Z" fill="#ffbf37" stroke="#733701" stroke-width="1.6"/>
    <path d="M14 13h3v18h-3z" fill="#fff6ad"/>
    <path d="M20 13h3v18h-3z" fill="#d77d0b"/>
    <path d="M12.5 18l11-3m-11 7 11-3m-11 7 11-3m-11 7 11-3" stroke="#8e4508" stroke-width="2"/>
    <path d="M12.5 17l11-3m-11 7 11-3m-11 7 11-3m-11 7 11-3" stroke="#fff9ba" stroke-width="1.4"/>
    <path d="M7 6l5-3h12l5 3v6l-5 2H12l-5-2Z" fill="#ffcf4c" stroke="#753603" stroke-width="1.6"/>
    <path d="M8 6.5 13 8v5l-5-1.6Z" fill="#fffacf"/>
    <path d="m23 8 5-1.5v5L23 13Z" fill="#c36b04"/>
    <path d="M8 6l5-2.3h10L28 6l-5 1.5H13Z" fill="#fff4a8"/>
    <path d="M13 8h10" stroke="#fff" stroke-width="1.8"/>
  </g>
</svg>`;

export function boltCounter(count, limit) {
  if (!Number.isInteger(count) || count < 1) return '';
  const label = `Болты · ${fmt(count)} из ${fmt(limit)}`;
  const icons = count <= 2 ? boltIcon.repeat(count) : `${boltIcon}×${fmt(count)}`;
  const seconds = Math.max(.85, 2.4 / count);
  const glow = Math.min(9, 3 * count);
  return `<span class="bolt-counter" role="img" aria-label="${label}" title="${label}" style="--bolt-speed:${seconds}s;--bolt-glow:${glow}px">${icons}</span>`;
}

const barrelIcon = `<svg class="barrel-icon" viewBox="0 0 52 56" aria-hidden="true">
  <path d="M8 8Q1 28 8 48Q26 59 44 48Q51 28 44 8Z" fill="#e59842" stroke="#54290e" stroke-width="2"/>
  <path d="M9 10Q3 28 9 47l5 2Q10 30 15 11Zm12 2q-2 20 1 40l6 1V12Z" fill="#ffcf79"/>
  <path d="M36 10q5 18 1 40l6-3q6-19 0-38Z" fill="#a55320"/>
  <path d="M15 10q-4 18 0 40m6-39q-2 22 0 41m8-40v40m7-41q4 18 0 40" fill="none" stroke="#81401a" stroke-width="1.6"/>
  <path d="M6 15q20 8 40 0l1 5q-21 8-42 0Zm-1 20q21 8 42 0l-1 5q-20 8-40 0Z" fill="#a4bdc1" stroke="#3b4141" stroke-width="1.7"/>
  <path d="m12 18 6 1.5M12 38l6 1.5" stroke="#f6fffa" stroke-width="2.6"/>
  <ellipse cx="26" cy="8" rx="18" ry="5.6" fill="#ffce78" stroke="#613316" stroke-width="2"/>
  <ellipse cx="26" cy="8" rx="13.5" ry="3" fill="#bd6325"/>
  <circle cx="27" cy="32" r="3.1" fill="#6d3819" stroke="#f4b757" stroke-width="1.6"/>
</svg>`;

function barrelScore(number, attempts, limit) {
  const turn = Math.min(attempts + 1, limit);
  return `<div class="player-score barrel-score">${barrelIcon}<span class="barrel-caption">
    <strong>Бочка № ${fmt(number)}</strong><span>Ход ${fmt(turn)}/${fmt(limit)}</span>
  </span></div>`;
}

function boltReset(event) {
  if (event?.penalty == null) return '';
  const amount = event.penalty ? signed(-event.penalty) + ' · ' : '';
  return `<span class="bolt-reset">${amount}Сброс болтов</span>`;
}

export function renderPlayers(players, rules, result) {
  const last = result.rows.at(-1);
  const cards = players.map((name, index) => {
    const score = result.scores[index];
    const display = score < 0 ? '−' + fmt(Math.abs(score)) : fmt(score);
    const length = display.replace(/\s/g, '').length;
    const size = length >= 7 ? ' score-long score-verylong' : length >= 4 ? ' score-long' : '';
    const progress = Math.max(0, Math.min(Number(rules.target), score));
    const barrel = result.barrels[index];
    const delta = last?.deltas[index];
    const bolt = rules.boltsEnabled ? last?.boltEvents[index] : null;
    const onlyBoltPenalty = bolt?.penalty != null && delta === -bolt.penalty;
    const change = delta && !onlyBoltPenalty ? `<span class="player-delta${delta < 0 ? ' negative' : ''}">${signed(delta)}</span>` : '';
    const bolts = rules.boltsEnabled ? boltCounter(result.bolts[index], rules.boltEvery) + boltReset(bolt) : '';
    const scoreMarkup = barrel
      ? barrelScore(result.barrelNumbers?.[index] ?? 1, barrel.attempts, rules.barrelAttempts)
      : `<div class="player-score${score < 0 ? ' negative' : ''}${size}">${display}<span class="score-unit">очк.</span></div>`;
    return `<article class="player-card" data-player="${index}">
      <div class="player-top"><span class="player-name" title="${esc(name)}">${esc(name)}</span><span class="player-suit" aria-hidden="true">${SUITS[index]}</span></div>
      ${scoreMarkup}
      <div class="player-meta">${change}${bolts}</div>
      <div class="progress-track" role="progressbar" aria-label="Прогресс до победы — ${esc(name)}" aria-valuemin="0" aria-valuemax="${Number(rules.target)}" aria-valuenow="${progress}"><div class="progress-fill" style="width:${progress / rules.target * 100}%"></div></div>
    </article>`;
  });
  const roles = result.winners.length ? '' : renderRoles(players, result.dealer);
  return `<div class="players-grid${players.length === 4 ? ' four' : ''}">${cards.join('')}</div>${roles}`;
}

// The same descriptions appear in the preview, the journal and the spectator view.
// Never infer a reason from a net delta: one player can incur several penalties.
export function renderEvents(rules, row, index) {
  const events = row.events?.[index] ?? [];
  const labels = [];
  const line = (text, danger = false) => labels.push(`<span class="score-reason${danger ? ' loss' : ''}">${esc(text)}</span>`);
  const barrel = (number, turn) => `Бочка № ${fmt(number)} · ход ${fmt(turn)}/${fmt(rules.barrelAttempts)}`;
  const charge = n => n ? ' · ' + signed(-n) : '';
  const { round } = row;
  const quick = round?.type === 'play' && round.contractor === index && typeof round.taken === 'boolean';
  const endedByOrder = (quick && !round.taken) || events.some(([code, needed, points]) => ['miss', 'rospis', 'fine'].includes(code) || (code === 'short' && points < needed));
  if (round?.type === 'play' && round.aces === index) line('Тузовый марьяж · +200 к взяткам');
  if (quick) line(`${round.taken ? 'Взял' : 'Не взял'} заказ · ${fmt(round.bid)}`, !round.taken);
  const bolt = row.boltEvents[index];
  if (bolt) {
    labels.push(`<span class="ledger-bolt${bolt.penalty == null ? '' : ' penalty'}">Болт ${fmt(bolt.count)}/${fmt(rules.boltEvery)}</span>`);
    if (bolt.penalty != null) {
      const n = bolt.count;
      const word = n === 1 ? 'болт' : n >= 2 && n <= 4 ? 'болта' : 'болтов';
      if (bolt.penalty) line(`${signed(-bolt.penalty)} за ${fmt(n)} ${word}`, true);
      line('Сброс болтов');
    }
  }
  for (const [kind, a, b, c] of events) {
    switch (kind) {
      case 'miss': line(`Недобор · ${fmt(b)} из ${fmt(a)}${charge(c)}`, true); break;
      case 'short': line(!quick && b < a ? `Набрано ${fmt(b)} из ${fmt(a)}` : `Заказ ниже ${fmt(a)}`, true); break;
      case 'rospis': line('Роспись' + charge(a), true); break;
      case 'adjust': line('Поправка ' + signed(a), a < 0); break;
      case 'entry': line(`Бочка № ${fmt(a)} · вход`); break;
      case 'wait': line('Бочка № ' + fmt(a) + ' · ход не потрачен'); break;
      case 'turn': line(barrel(a, b)); break;
      case 'win': line(barrel(a, b) + ' · победа'); break;
      case 'fall':
      case 'zero':
        line(barrel(a, b));
        if (!endedByOrder) line('Ходы закончились');
        line(kind === 'zero' ? 'Третье падение → 0' : 'Падение' + charge(c), true);
        break;
      case 'fine': line('Штраф за болты снял с бочки № ' + fmt(a), true); break;
      case 'editOff': line(barrel(a, b) + ' · снятие вручную'); break;
      case 'clear': line(`Серия прервана · сброс болтов (${fmt(a)})`); break;
      case 'roundZero': line(`Округление ${fmt(a)} → 0`); break;
    }
  }
  if (row.resets.includes(index)) line('Самосвал · 555 → 0', true);
  return labels.join('');
}

function ledgerCell(game, row, index) {
  const { round } = row;
  const skip = game.players.length === 4 && round.type !== 'adjust' && round.dealer === index;
  const delta = row.deltas[index];
  const boltOnly = row.boltEvents[index] && delta === 0;
  const change = skip ? '<span title="Сдаёт, пропускает">—</span>' : signed(delta);
  const untouched = round.type === 'adjust' && delta === 0 && !boltOnly && !row.events?.[index]?.length;
  const amount = untouched ? '<span aria-label="Без изменений">—</span>' : boltOnly ? '' : `<span class="delta-value${delta < 0 ? ' negative' : ''}">${change}</span>`;
  const total = row.scores[index];
  return `<td data-player="${index}">${amount}${renderEvents(game.rules, row, index)}
    <span class="running-total"><span class="visually-hidden">Всего </span>${total < 0 ? signed(total) : fmt(total)}</span></td>`;
}

export function renderLedger(game, result, mode, icon) {
  const edit = mode === 'edit';
  const controls = edit || mode === 'archive';
  const headings = game.players.map((name, index) => {
    const chars = Array.from(name);
    const short = chars.length > 10 ? chars.slice(0, 9).join('') + '…' : name;
    return `<th scope="col" data-player="${index}" title="${esc(name)}">${esc(short)}</th>`;
  });
  // Spectators receive only the tail of the journal. Corrections do not advance the deal number.
  let number = Number(result.roundCount);
  const rows = [...result.rows].reverse().map(row => {
    const { round } = row;
    const adjustment = round.type === 'adjust';
    const label = adjustment ? 'Поправка' : `№ ${number}`;
    const detail = adjustment ? (controls && round.note) || 'Ручной счёт'
      : `${game.players[round.contractor]} · ${round.bid}${round.type === 'rospis' ? ' · роспись' : ''}`;
    const cells = game.players.map((_, index) => ledgerCell(game, row, index)).join('');
    let action = '';
    if (controls) {
      const description = adjustment ? (edit ? 'Исправить корректировку' : 'Подробности корректировки')
        : `${edit ? 'Исправить сдачу' : 'Подробности сдачи'} ${number}`;
      action = `<td><button class="icon-button" data-action="${edit ? 'edit-round' : 'round-details'}" data-id="${esc(round.id)}" aria-label="${description}">${icon(edit ? 'edit' : 'info')}</button></td>`;
    }
    if (!adjustment) number--;
    return `<tr><td><span class="round-title">${label}</span><span class="round-note" title="${esc(detail)}">${esc(detail)}</span></td>${cells}${action}</tr>`;
  });
  const actionHeading = controls ? '<th scope="col"><span class="visually-hidden">Запись</span></th>' : '';
  return `<div class="table-scroll"><table class="ledger-table${controls ? '' : ' watch-table'}"><thead><tr><th scope="col">Сдача</th>${headings.join('')}${actionHeading}</tr></thead><tbody>${rows.join('')}</tbody></table></div>`;
}

export function renderRoles(players, dealer) {
  const count = players.length;
  const roles = [
    [dealer, 'Сдаёт', `<rect x="3" y="6" width="15" height="21" rx="3" fill="none" stroke="currentColor" stroke-width="2"/>
      <g class="role-deal"><rect x="12" y="4" width="15" height="21" rx="3" fill="currentColor"/>
        <path d="m19.5 9 4 5.5-4 5.5-4-5.5Z" fill="var(--felt)"/></g>`],
    [(dealer + 1) % count, 'На 100', `<g class="role-bid">
      <circle cx="16" cy="16" r="15" fill="currentColor"/>
      <circle cx="16" cy="16" r="12" fill="none" stroke="var(--felt)" stroke-width="2" stroke-dasharray="4.7 4.7"/>
      <text x="16" y="20" text-anchor="middle" fill="var(--felt)" font-size="11" font-weight="800">100</text></g>`],
    [(dealer + count - 1) % count, 'Снимает', `<g fill="currentColor">
      <rect x="5" y="20" width="22" height="6" rx="2"/>
      <rect class="role-cut" x="5" y="11" width="22" height="6" rx="2"/></g>
      <path d="M7 6h13m-4-4 4 4-4 3" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>`],
  ];
  return `<div class="next-roles" role="group" aria-label="Следующая сдача">${roles.map(([seat, label, art]) => {
    const name = esc(players[seat]);
    return `<div class="seat-role" data-player="${seat}">
      <svg viewBox="0 0 32 32" aria-hidden="true">${art}</svg>
      <span>${label}</span><strong title="${name}">${name}</strong>
    </div>`;
  }).join('')}</div>`;
}
