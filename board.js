// Shared by the scorekeeper and the read-only spectator page.
export const SUITS = ['♠', '♥', '♣', '♦'];
export const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
export const fmt = value => Number(value).toLocaleString('ru-RU');
export const signed = value => value > 0 ? `+${fmt(value)}` : value < 0 ? `−${fmt(Math.abs(value))}` : '0';

function boltCounter(count, limit) {
  const dots = limit <= 5 ? Array.from({ length: limit }, (_, i) =>
    `<i class="bolt-dot${i < count ? ' filled' : ''}"></i>`).join('') : '';
  return `<span class="bolt-counter">Болты ${fmt(count)}/${fmt(limit)}${dots ? `<span class="bolt-dots" aria-hidden="true">${dots}</span>` : ''}</span>`;
}

function boltReset(event, delta) {
  if (event?.penalty == null) return '';
  // A missed contract or another rule can make the net delta differ from the fine.
  const amount = delta === -event.penalty ? '' : `${signed(-event.penalty)} · `;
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
    const change = delta ? `<span class="player-delta${delta < 0 ? ' negative' : ''}">${signed(delta)}</span>` : '';
    const badge = barrel ? `<span class="barrel-badge">Бочка ${fmt(barrel.attempts)}/${fmt(rules.barrelAttempts)}</span>` : '';
    const bolts = rules.boltsEnabled ? boltCounter(result.bolts[index], rules.boltEvery) + boltReset(last?.boltEvents[index], delta) : '';
    return `<article class="player-card" data-player="${index}">
      <div class="player-top"><span class="player-name" title="${esc(name)}">${esc(name)}</span><span class="player-suit" aria-hidden="true">${SUITS[index]}</span></div>
      <div class="player-score${score < 0 ? ' negative' : ''}${size}">${display}<span class="score-unit">очк.</span></div>
      <div class="player-meta">${change}${badge}${bolts}${!badge && !bolts ? '<span>В игре</span>' : ''}</div>
      <div class="progress-track" role="progressbar" aria-label="Прогресс до победы — ${esc(name)}" aria-valuemin="0" aria-valuemax="${Number(rules.target)}" aria-valuenow="${progress}"><div class="progress-fill" style="width:${progress / rules.target * 100}%"></div></div>
    </article>`;
  });
  return `<div class="players-grid${players.length === 4 ? ' four' : ''}">${cards.join('')}</div>`;
}

function ledgerCell(game, row, index) {
  const { round } = row;
  const skip = game.players.length === 4 && round.type !== 'adjust' && round.dealer === index;
  const delta = row.deltas[index];
  const change = skip ? '<span title="Сдаёт, пропускает">—</span>' : signed(delta);
  const total = row.resets.includes(index) ? '555 → 0' : fmt(row.scores[index]);
  const bolt = row.boltEvents[index];
  const mark = bolt ? `<span class="ledger-bolt${bolt.penalty == null ? '' : ' penalty'}">Болт ${fmt(bolt.count)}/${fmt(game.rules.boltEvery)}</span>` : '';
  return `<td data-player="${index}"><span class="delta-value${delta < 0 ? ' negative' : ''}">${change}</span><span class="running-total">${total}</span>${mark}${boltReset(bolt, delta)}</td>`;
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
