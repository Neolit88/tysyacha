import { DEFAULT_RULES, SCORING_VERSION, ACE_BONUS, MAX_DEAL, createGame, deriveGame, dealPoints, validateGame, validateRound, upgradeBoltRules } from './engine.js';
import { renderLedger, renderPlayers, renderEvents, boltIcon, SUITS, esc, fmt, signed } from './board.js';
import { broadcast, createHost, restoreHost, snapshot } from './live.js';
import { qrSvg } from './qr.js';
import { getPwaState, installApp, prepareUpdate } from './pwa.js';

const STORAGE_KEY = 'tysyacha-v1';
const $ = selector => document.querySelector(selector);
const copy = value => JSON.parse(JSON.stringify(value));
const uid = () => globalThis.crypto?.randomUUID?.() || `r-${Date.now()}-${Math.random().toString(36).slice(2)}`;
const numeric = value => String(value ?? '').trim() === '' ? NaN : Number(value);
const dateLabel = value => new Date(value).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' });
const fullDate = value => new Date(value).toLocaleString('ru-RU', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
const paths = {
  plus: '<path d="M12 5v14M5 12h14"/>', close: '<path d="m6 6 12 12M6 18 18 6"/>',
  trophy: '<path d="M8 3h8v6a4 4 0 0 1-8 0V3ZM8 5H4v2a4 4 0 0 0 4 4M16 5h4v2a4 4 0 0 1-4 4M12 13v5M8 21h8M9 18h6v3"/>',
  edit: '<path d="m15 4 5 5M4 20l5-1L20 8a2.1 2.1 0 0 0-5-5L4 14v6Z"/>',
  players: '<circle cx="9" cy="7" r="3"/><path d="M3 20v-2a6 6 0 0 1 12 0v2M16 4a3 3 0 0 1 0 6M18 14a5 5 0 0 1 3 4v2"/>',
  cards: '<rect x="8" y="3" width="12" height="17" rx="2"/><path d="m8 7-3-1a2 2 0 0 0-2 2l1 12a2 2 0 0 0 2 2l8-1M14 8l2 3-2 3-2-3 2-3Z"/>',
  undo: '<path d="M9 4 4 9l5 5M4 9h9a6 6 0 0 1 0 12h-2"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  rules: '<path d="M4 6h7M15 6h5M4 12h3M11 12h9M4 18h9M17 18h3M11 3v6M7 9v6M17 15v6"/>',
  'check-circle': '<circle cx="12" cy="12" r="9"/><path d="m8 12 3 3 5-6"/>',
  download: '<path d="M12 3v12m-5-5 5 5 5-5M4 16v4a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-4"/>',
  upload: '<path d="M12 16V4m-5 5 5-5 5 5M4 16v4a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-4"/>',
  install: '<rect x="6" y="2" width="12" height="20" rx="3"/><path d="M10 18h4M12 7v6M9 10h6"/>',
  wifi: '<path d="M3 8a15 15 0 0 1 18 0M6 12a10 10 0 0 1 12 0M9 16a5 5 0 0 1 6 0"/><circle cx="12" cy="20" r=".6" fill="currentColor"/>',
  offline: '<path d="m3 3 18 18M3 8a15 15 0 0 1 3-2M10 5a15 15 0 0 1 11 3M6 12a10 10 0 0 1 5-2M15 11a10 10 0 0 1 3 1M9 16a5 5 0 0 1 6 0"/><circle cx="12" cy="20" r=".6" fill="currentColor"/>',
  trash: '<path d="M4 6h16M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7M14 10v7"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7h.01"/>',
  archive: '<rect x="3" y="3" width="18" height="5" rx="1"/><path d="M5 8v13h14V8M10 12h4"/>',
  share: '<path d="M12 16V3m-4 4 4-4 4 4M7 10H4v11h16V10h-3"/>',
};
function icon(name, cls = '') { return `<svg class="icon ${cls}" viewBox="0 0 24 24" aria-hidden="true">${paths[name] || paths.info}</svg>`; }
function hydrateIcons() { document.querySelectorAll('[data-icon]').forEach(node => { node.innerHTML = icon(node.dataset.icon); }); }

let storageIssue = '';
let recoveryRaw = null;
let loadedRevision = null;
let currentView = 'game';
let archiveId = null;
let roundDraft = null;
let editRoundIndex = -1;
let setupDraft = null;
let toastTimer;
let confirmAction = null;
let importDraft = null;
let dialogDirty = false;
const modal = $('#modal');
let showing = null;

function initialStore() { return { version: 1, revision: uid(), activeGame: createGame(['Артём', 'Игрок 2', 'Игрок 3']), games: [], lastBackupAt: null }; }
function validateStore(data) {
  if (!data || typeof data !== 'object' || data.version !== 1 || !Array.isArray(data.games) || data.games.length > 200) return ['Этот файл не похож на сохранение «Тысячи» или содержит больше 200 партий.'];
  const all = [data.activeGame, ...data.games];
  const ids = new Set();
  for (const game of all) {
    const errors = validateGame(game);
    if (errors.length) return errors;
    if (ids.has(game.id)) return ['В сохранении повторяется одна и та же партия.'];
    ids.add(game.id);
  }
  data.activeGame = upgradeBoltRules(data.activeGame);
  data.games = data.games.map(upgradeBoltRules);
  return [];
}
function loadStore() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      try {
        const parsed = JSON.parse(raw);
        const errors = validateStore(parsed);
        if (errors.length) throw new Error(errors[0]);
        loadedRevision = parsed.revision ?? null;
        return parsed;
      } catch {
        recoveryRaw = raw;
        storageIssue = 'Сохранение не удалось прочитать. Скачайте исходный файл, затем начните новую партию или восстановите резервную копию.';
      }
    }
  } catch { storageIssue = 'Браузер не разрешил сохранять данные. Счёт будет доступен до закрытия страницы — выгружайте резервную копию.'; }
  return initialStore();
}
let store = loadStore();

function persist(next, { discardRecovery = false } = {}) {
  if (recoveryRaw && !discardRecovery) { toast('Сначала скачайте исходное сохранение и начните новую партию.', true); return false; }
  try {
    const disk = localStorage.getItem(STORAGE_KEY);
    if (disk && !recoveryRaw) {
      const diskState = JSON.parse(disk);
      if ((diskState.revision ?? null) !== loadedRevision) {
        if (!validateStore(diskState).length) {
          store = diskState; loadedRevision = diskState.revision ?? null;
          closeModal(true); render(); toast('Счёт изменился в другом окне. Данные обновлены, проверьте сдачу.', true);
          return false;
        }
        throw new Error('conflicting storage');
      }
    }
    next.revision = uid();
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    loadedRevision = next.revision;
    storageIssue = '';
    recoveryRaw = null;
  } catch {
    storageIssue = 'Не удалось сохранить данные на устройстве. Партия остаётся на экране — скачайте резервную копию до закрытия приложения.';
  }
  store = next;
  return true;
}
function commit(next, message, options) {
  if (!persist(next, options)) return false;
  closeModal(true); render();
  toast(storageIssue ? 'Записано на экране. Не забудьте скачать резервную копию.' : message, !!storageIssue);
  return true;
}
function toast(message, error = false) {
  clearTimeout(toastTimer);
  const node = $('#toast'); node.textContent = message; node.className = `toast show${error ? ' error' : ''}`;
  toastTimer = setTimeout(() => { node.className = 'toast'; }, error ? 6000 : 3200);
}
function allGames() { return [...(store.activeGame.rounds.length ? [store.activeGame] : []), ...store.games]; }
function currentGame() { return archiveId ? store.games.find(game => game.id === archiveId) || store.activeGame : store.activeGame; }
function warningMarkup() { return storageIssue ? `<div class="storage-warning" role="alert">${esc(storageIssue)} <button class="button button-small" data-action="${recoveryRaw ? 'recover-download' : 'export'}">${icon('download')}Скачать копию</button></div>` : ''; }

function render() {
  document.querySelectorAll('[data-view]').forEach(node => { const selected = node.dataset.view === currentView; node.classList.toggle('active', selected); if (selected) node.setAttribute('aria-current', 'page'); else node.removeAttribute('aria-current'); });
  const count = allGames().length;
  $('#history-count').textContent = count; $('#history-count').hidden = !count;
  $('#main').innerHTML = warningMarkup() + (currentView === 'history' ? renderHistory() : renderGame(currentGame(), !!archiveId));
  $('#storage-status').innerHTML = icon(storageIssue ? 'info' : 'check-circle') + (storageIssue ? 'Скачайте копию для сохранности' : 'Сохраняется на этом устройстве');
  updatePwa(getPwaState());
  hydrateIcons();
  syncSharing();
}
function renderGame(game, isArchive = false) {
  const result = deriveGame(game);
  const roundsLabel = result.roundCount ? `Сыграно сдач: ${result.roundCount}` : 'Всё готово для первой сдачи';
  const winnerNames = result.winners.map(index => esc(game.players[index])).join(' и ');
  const title = result.winner !== null ? 'Партия сыграна.' : 'Игра продолжается.';
  return `${isArchive ? `<div class="view-archive-note"><span>${icon('archive')} Партия от ${esc(fullDate(game.createdAt))}</span><button class="button button-quiet" data-action="resume" data-id="${esc(game.id)}">Вернуть к столу</button></div>` : ''}
    <div class="page-heading"><div><div class="eyebrow">В кругу своих</div><h1>${game.rounds.length ? title : 'Собрались? Раздаём.'}</h1><p class="subtitle">Карты в руках. Порядок в счёте.</p></div><div class="heading-actions"><button class="button button-outline" data-action="new-game">${icon('plus')}<span><span class="label-desktop">Новая </span>партия</span></button></div></div>
    ${result.winner !== null ? `<div class="win-banner"><div class="win-content"><span class="winner-trophy">${icon('trophy')}</span><div><h2>${winnerNames} ${result.winners.length > 1 ? 'победили!' : 'побеждает!'}</h2><p>${fmt(Math.max(...result.scores))} очков · ${result.roundCount} сдач. Есть повод для реванша.</p></div></div><button class="button button-primary" data-action="new-game">Сыграть ещё</button></div>` : ''}
    <div class="game-layout"><div class="game-main"><section class="scoreboard" aria-label="Счёт игроков"><div class="scoreboard-top"><span class="scoreboard-label">За столом · ${game.players.length} игрока</span><span class="target-label">${icon('trophy')}До ${fmt(game.rules.target)}</span></div>${renderPlayers(game.players, game.rules, result)}<div class="scoreboard-bottom"><span>${roundsLabel}</span>${!isArchive && location.protocol !== 'file:' ? `<button data-action="show-share">${icon('share')}<span id="share-indicator">Показать счёт</span></button>` : ''}${!isArchive ? `<button data-action="players">${icon('players')}Участники</button>` : `<span>${esc(dateLabel(game.createdAt))}</span>`}</div></section>
    <section class="ledger" aria-labelledby="ledger-title"><div class="section-header"><div><h2 id="ledger-title">Ход игры${result.rows.length ? `<span class="round-count">${result.rows.length}</span>` : ''}</h2><p class="section-subtitle">Каждая сдача на своём месте</p></div>${icon('cards')}</div>${result.rows.length ? renderLedger(game, result, isArchive ? 'archive' : 'edit', icon) : `<div class="empty-ledger"><div class="mini-cards" aria-hidden="true"><span class="mini-card">♣</span><span class="mini-card">♠</span><span class="mini-card">♥</span></div><h3>Большая игра начинается с нуля</h3><p>Запишите первую сдачу — мы посчитаем очки и сохраним результат.</p></div>`}
    ${!isArchive ? `<div class="ledger-actions"><button class="button button-quiet button-small" data-action="undo" ${!game.rounds.length ? 'disabled' : ''}>${icon('undo')}Отменить последнюю</button><button class="button button-quiet button-small" data-action="adjust" ${result.winner !== null ? 'disabled' : ''}>${icon('edit')}Корректировка</button></div>` : ''}</section></div>
    <aside class="game-sidebar"><section class="next-round"><div class="next-round-heading"><h2>${result.winner !== null ? 'До следующей игры' : `Сдача № ${result.roundCount + 1}`}</h2><span class="round-number" aria-hidden="true">${String(result.roundCount + 1).padStart(2, '0')}</span></div><p>${result.winner !== null ? 'Результаты сохранены. Начнём новую партию?' : 'Укажите заказ и очки. Остальное посчитаем.'}</p><button class="button button-primary button-full" data-action="${isArchive ? 'resume' : result.winner !== null ? 'new-game' : 'add-round'}" ${isArchive ? `data-id="${esc(game.id)}"` : ''}>${icon(isArchive ? 'cards' : 'plus')}${isArchive ? 'Вернуть к столу' : result.winner !== null ? 'Новая партия' : 'Записать сдачу'}</button></section>
    <section class="rules-card"><div class="rules-heading"><h3>По вашим правилам</h3>${icon('rules')}</div><div class="rule-line"><span>Бочка</span><strong>${game.rules.barrelEnabled ? `${fmt(game.rules.barrelAt)} · ${game.rules.barrelAttempts} попытки` : 'Выключена'}</strong></div><div class="rule-line"><span>Болты</span><strong>${game.rules.boltsEnabled ? `${game.rules.boltEvery} → −${game.rules.boltPenalty}` : 'Выключены'}</strong></div><div class="rule-line"><span>Округление</span><strong>${game.rules.rounding === 1 ? 'Без округления' : `До ${game.rules.rounding}`}</strong></div><div class="rule-line"><span>Роспись</span><strong>По ½ заказа</strong></div><div class="rule-line"><span>Самосвал</span><strong>555 → 0</strong></div><button class="button button-quiet" data-action="rules" ${isArchive ? 'data-readonly="true"' : ''}>${icon('rules')}${isArchive ? 'Посмотреть правила' : 'Настроить правила'}</button></section>
    <div class="save-note">${icon(storageIssue ? 'info' : 'check-circle')}<p>${storageIssue ? 'Скачайте копию перед закрытием приложения.' : 'Можно закрыть приложение.<br>Партия дождётся вас.'}</p></div></aside></div>`;
}
function renderHistory() {
  const games = allGames();
  return `<div class="page-heading"><div><div class="eyebrow">За этим столом</div><h1>Есть что вспомнить.</h1><p class="subtitle">Ваши партии, результаты и реванши.</p></div><button class="button button-outline" data-action="new-game">${icon('plus')}Новая партия</button></div>${games.length ? `<div class="history-grid">${games.map(game => {
    const result = deriveGame(game), isCurrent = game.id === store.activeGame.id;
    return `<article class="history-card"><div class="history-card-header"><span>${esc(dateLabel(game.createdAt))}</span><span>${result.winner !== null ? 'Завершена' : isCurrent ? 'За столом' : 'На паузе'}</span></div><h2>${result.winner !== null ? 'Победа ' + result.winners.map(index => esc(game.players[index])).join(' и ') : 'Игра до ' + fmt(game.rules.target)}</h2><p class="section-subtitle">${result.roundCount} сдач · ${game.players.length} игрока</p><div style="margin-top:15px">${game.players.map((name, index) => `<div data-player="${index}" class="history-player ${result.winners.includes(index) ? 'winner' : ''}"><span>${SUITS[index]} ${esc(name)}</span><span>${fmt(result.scores[index])}</span></div>`).join('')}</div><div class="history-card-actions"><button class="button button-outline button-small" data-action="view-game" data-id="${esc(game.id)}">${isCurrent ? 'К партии' : 'Открыть'}</button>${!isCurrent ? `<button class="icon-button" data-action="delete-game" data-id="${esc(game.id)}" aria-label="Удалить партию от ${esc(dateLabel(game.createdAt))}">${icon('trash')}</button>` : ''}</div></article>`;
  }).join('')}</div>` : `<div class="history-empty">${icon('clock')}<h2>Здесь появятся ваши партии</h2><p>После первой записанной сдачи игра появится в истории. Можно вернуться к ней в любой момент.</p><button class="button button-primary" data-view="game">К столу</button></div>`}<div class="history-toolbar"><button class="button button-outline" data-action="export">${icon('download')}Скачать резервную копию</button><button class="button button-quiet" data-action="import">${icon('upload')}Восстановить из файла</button></div><p class="backup-time">${store.lastBackupAt ? `Последняя выгрузка: ${esc(fullDate(store.lastBackupAt))}. ` : ''}История хранится на этом устройстве. Копия поможет перенести её на другое.</p>`;
}

function modalHeader(title, subtitle = '') { return `<div class="modal-header"><div><h2 id="modal-title">${title}</h2>${subtitle ? `<p class="modal-subtitle">${subtitle}</p>` : ''}</div><button type="button" class="icon-button" data-action="close-modal" aria-label="Закрыть">${icon('close')}</button></div>`; }
function showModal(html) { $('#modal-content').innerHTML = html; dialogDirty = false; if (!modal.open) modal.showModal(); }
function closeModal(force = false) {
  if (!force && dialogDirty && !window.confirm('Закрыть без сохранения изменений?')) return;
  modal.close(); dialogDirty = false; confirmAction = null; roundDraft = null; importDraft = null;
}
function showErrors(errors) { const node = $('#form-errors'); if (node) { node.innerHTML = errors.map(error => `<div>${esc(error)}</div>`).join(''); node.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); } }
function askConfirm(title, body, label, action, danger = false) {
  showModal(`${modalHeader(esc(title))}<div class="modal-body"><p class="destructive-note">${esc(body)}</p></div><div class="modal-actions"><button class="button button-quiet" data-action="close-modal">Отмена</button><button class="button ${danger ? 'button-danger' : 'button-primary'}" data-action="confirm">${esc(label)}</button></div>`);
  confirmAction = action;
}

function showSharing() {
  if (restoring) return;
  if (!showing) {
    showModal(`${modalHeader('Показать счёт', 'Подключите телефон или планшет как табло зрителя.')}
      <div class="modal-body share-info">
        <p>Вы вводите очки здесь. По ссылке можно только смотреть имена игроков, счёт, болты и последние сдачи этой партии.</p>
        <p>Для показа нужен интернет. Зашифрованное табло передаётся через временный кеш Valkeyrie. Заметки и архив остаются на вашем устройстве.</p>
        <p class="field-tip">Эту вкладку можно обновлять. При смене партии потребуется новая ссылка.</p>
        <div id="form-errors" class="error-box" role="alert"></div>
      </div>
      <div class="modal-actions"><button class="button button-quiet" data-action="close-modal">Отмена</button>
      <button class="button button-primary" data-action="start-share">Включить показ</button></div>`);
    return;
  }
  showModal(`${modalHeader('Табло зрителя', 'Отсканируйте код камерой другого устройства или отправьте ссылку.')}
    <div class="modal-body share-body">
      <div id="share-status" role="status"></div>
      <div id="invitation" hidden>
        <div class="share-qr" role="img" aria-label="QR-код для просмотра счёта">${qrSvg(showing.link)}</div>
        <input aria-label="Ссылка для просмотра" id="share-link" value="${esc(showing.link)}" readonly />
        <div class="share-tools"><button class="button button-outline" data-action="share-copy">Скопировать</button>
        ${navigator.share ? '<button class="button button-outline" data-action="share-send">Поделиться</button>' : ''}</div>
        <p class="field-hint">По ссылке любой может смотреть эту партию. ${showing.host.resumable
          ? 'После обновления этой вкладки показ продолжится с тем же QR-кодом.'
          : 'Браузер не сохранил сеанс. После обновления вкладки потребуется новый QR-код.'}</p>
      </div>
    </div>
    <div class="modal-actions"><button class="button button-danger" data-action="stop-share">Остановить показ</button>
      <button class="button button-primary" data-action="close-modal">К игре</button></div>`);
  $('#share-link').addEventListener('click', event => event.target.select());
  sharingStatus();
}

let restoring = null;

function sharingStatus() {
  const state = showing?.status;
  const indicator = $('#share-indicator');
  if (indicator) {
    indicator.textContent = restoring ? 'Восстанавливаем…' : !state ? 'Показать счёт' : state === 'live' ? 'Показ включён' : state === 'offline' ? 'Нет связи' : 'Отправляем…';
    indicator.dataset.state = state || '';
  }
  if (!showing || !$('#share-status')) return;
  $('#invitation').hidden = !showing.sent;
  $('#share-status').textContent = state === 'live' ? 'Показ включён · только просмотр' :
    state === 'offline' ? 'Нет связи с сервисом показа. Повторяем подключение. Можно продолжать игру.' : 'Обновляем табло…';
}

function connectHost(host) {
  const link = new URL('./watch.html?v=1.2.0', location.href);
  link.hash = host.fragment;
  const sender = broadcast(host, status => {
    if (showing?.sender !== sender) return;
    showing.status = status;
    if (status === 'live') showing.sent = true;
    sharingStatus();
  });
  showing = { gameId: store.activeGame.id, host, sender, link: link.href, status: 'sending', sent: false };
  syncSharing();
}

async function restoreSharing() {
  const gameId = store.activeGame.id;
  const request = restoring = { gameId };
  try {
    const host = await restoreHost(storageIssue ? null : gameId);
    if (!host) return;
    if (request !== restoring || gameId !== store.activeGame.id || storageIssue) {
      host.forget();
      return;
    }
    connectHost(host);
  } catch {
    if (request === restoring) toast('Не удалось восстановить показ. Включите его заново и отправьте новую ссылку.', true);
  } finally {
    if (request === restoring) restoring = null;
    sharingStatus();
  }
}

async function startSharing(button) {
  if (showing || restoring) return;
  const game = store.activeGame;
  button.disabled = true;
  try {
    const host = await createHost(storageIssue ? null : game.id);
    if (!modal.open || !button.isConnected || game !== store.activeGame) { host.forget(); return; }
    connectHost(host);
    showSharing();
  } catch {
    stopSharing();
    if (button.isConnected) showErrors(['Не удалось создать защищённую ссылку. Откройте приложение по HTTPS в Safari или Chrome.']);
    else { closeModal(true); toast('Не удалось начать показ.', true); }
  } finally { button.disabled = false; }
}

function syncSharing() {
  const game = store.activeGame;
  if (restoring && restoring.gameId !== game.id) stopSharing();
  if (!showing) { sharingStatus(); return; }
  if (game.id !== showing.gameId) { stopSharing(); return; }
  if (storageIssue) showing.host.forget();
  if (showing.game !== game) {
    showing.game = game;
    showing.sender.update(snapshot(game, deriveGame(game)));
  }
  sharingStatus();
}

function stopSharing() {
  restoring = null;
  showing?.sender.stop();
  showing = null;
  sharingStatus();
}

async function copyInvitation() {
  const input = $('#share-link');
  if (!showing || !input) return;
  const button = $('[data-action="share-copy"]');
  try {
    await navigator.clipboard.writeText(showing.link);
    button.textContent = 'Скопировано';
  } catch {
    input.focus();
    input.select();
    $('#share-status').textContent = 'Скопируйте выделенную ссылку вручную.';
  }
}
async function sendInvitation() {
  if (!showing) return;
  try { await navigator.share({ title: 'Тысяча · Табло зрителя', url: showing.link }); }
  catch (error) { if (error.name !== 'AbortError') await copyInvitation(); }
}

window.addEventListener('online', () => showing?.sender.resend());
window.addEventListener('pagehide', event => {
  if (modal.open && $('#share-status')) closeModal(true);
  // Reload must never send the signed end-of-show message.
  if (event.persisted || showing?.host.resumable) showing?.sender.pause();
  else if (showing) stopSharing();
});
window.addEventListener('pageshow', event => {
  if (event.persisted) showing?.sender.resume();
});
document.addEventListener('visibilitychange', () => { if (!document.hidden) showing?.sender.resend(); });
void restoreSharing();

function openSetup(mode = 'new') {
  setupDraft = { mode, names: store.activeGame.players.slice(), count: store.activeGame.players.length };
  renderSetup();
}
function readSetup() { const inputs = document.querySelectorAll('[name="player-name"]'); if (inputs.length) setupDraft.names = Array.from(inputs, input => input.value); }
function renderSetup() {
  const isEdit = setupDraft.mode === 'edit';
  const canCount = !isEdit || !store.activeGame.rounds.length;
  showModal(`<form id="setup-form" novalidate>${modalHeader(isEdit ? 'Кто за столом?' : 'Новая партия', isEdit ? 'Имена можно поменять в любой момент.' : 'Хорошая компания — главное условие.')}
    <div class="modal-body"><div id="form-errors" class="error-box" role="alert"></div>${canCount ? `<div class="segmented" aria-label="Количество игроков"><button type="button" class="${setupDraft.count === 3 ? 'active' : ''}" data-action="player-count" data-count="3">Трое игроков</button><button type="button" class="${setupDraft.count === 4 ? 'active' : ''}" data-action="player-count" data-count="4">Четверо игроков</button></div>` : ''}<div class="setup-names">${Array.from({ length: setupDraft.count }, (_, index) => `<label class="setup-name" data-player="${index}"><span aria-hidden="true">${SUITS[index]}</span><input class="compact-input" name="player-name" aria-label="Имя игрока ${index + 1}" type="text" autocomplete="off" maxlength="24" value="${esc(setupDraft.names[index] ?? `Игрок ${index + 1}`)}" required /></label>`).join('')}</div><p class="field-hint">${setupDraft.count === 4 ? 'Вчетвером сдающий пропускает свою сдачу. Очередь меняется автоматически.' : 'Первым сдаёт первый игрок в списке. Далее — по очереди.'}</p>${!isEdit && store.activeGame.rounds.length ? '<div class="field-tip" style="margin-top:20px">Текущая партия останется в истории. Настройки правил перенесутся в новую.</div>' : ''}${recoveryRaw ? '<div class="field-tip">Новое сохранение заменит повреждённые данные. Сначала скачайте исходный файл через сообщение на главном экране.</div>' : ''}</div><div class="modal-actions"><button type="button" class="button button-quiet" data-action="close-modal">Отмена</button><button type="submit" class="button button-primary">${isEdit ? 'Сохранить имена' : 'Начать игру'}</button></div></form>`);
}
function saveSetup() {
  readSetup();
  try {
    const names = setupDraft.names.map(name => name.trim());
    const next = copy(store);
    if (setupDraft.mode === 'edit') {
      next.activeGame.players = names;
      const errors = validateGame(next.activeGame); if (errors.length) { showErrors(errors); return; }
    } else {
      const { rospisReward, ...currentRules } = store.activeGame.rules;
      const newGame = createGame(names, currentRules);
      if (next.activeGame.rounds.length) {
        if (next.games.length >= 200) { showErrors(['В истории уже 200 партий. Скачайте копию и удалите ненужную партию.']); return; }
        next.games.unshift({ ...next.activeGame, archivedAt: new Date().toISOString() });
      }
      next.activeGame = newGame;
    }
    currentView = 'game'; archiveId = null;
    commit(next, setupDraft.mode === 'edit' ? 'Имена сохранены' : 'Новая партия. Хорошей игры!', { discardRecovery: setupDraft.mode === 'new' });
  } catch (error) { showErrors([error.message]); }
}

function openRound(id = null, type = 'play') {
  const game = store.activeGame;
  editRoundIndex = id ? game.rounds.findIndex(round => round.id === id) : -1;
  const base = { ...game, rounds: editRoundIndex < 0 ? game.rounds : game.rounds.slice(0, editRoundIndex) };
  const result = deriveGame(base);
  if (result.winner !== null) { toast('Партия завершена. Для исправления сначала отмените последнюю запись.', true); return; }
  roundDraft = editRoundIndex >= 0 ? copy(game.rounds[editRoundIndex]) : {
    id: uid(), type, dealer: result.dealer, contractor: (result.dealer + 1) % game.players.length, bid: 100,
    points: game.players.map((_, index) => game.players.length === 4 && index === result.dealer ? 0 : ''),
    adjustments: game.players.map(() => 0), note: '',
  };
  roundDraft.points ??= game.players.map((_, i) => game.players.length === 4 && i === roundDraft.dealer ? 0 : '');
  roundDraft.onBarrel = result.barrels.map(Boolean);
  if (roundDraft.type === 'adjust') {
    // Before manual bolts, every unchanged seat was saved as zero.
    roundDraft.adjustments = roundDraft.adjustments.map((n, i) => n === 0 && !roundDraft.adjustBolts?.[i] ? '' : n);
  }
  renderRoundForm();
}
function readRoundForm() {
  const form = $('#round-form'); if (!form || !roundDraft) return;
  const data = new FormData(form);
  if (data.has('contractor') && roundDraft.contractor !== numeric(data.get('contractor'))) {
    roundDraft.contractor = numeric(data.get('contractor'));
    delete roundDraft.taken;
    delete roundDraft.exact;
  }
  if (data.has('bid')) roundDraft.bid = numeric(data.get('bid'));
  roundDraft.note = String(data.get('note') ?? '').trim();
  if (roundDraft.type === 'play') {
    roundDraft.points = store.activeGame.players.map((_, index) => numeric(data.get(`points-${index}`)));
    if (Number.isFinite(roundDraft.points[roundDraft.contractor])) delete roundDraft.taken;
    roundDraft.aces = data.get('aces') ? numeric(data.get('aces')) : undefined;
  } else if (roundDraft.type === 'adjust') {
    roundDraft.adjustments = store.activeGame.players.map((_, i) => {
      const field = 'adjust-' + i;
      const value = data.get(field);
      if (document.getElementById(field).validity?.badInput) return NaN;
      return value == null || value === '' ? '' : numeric(value);
    });
  }
}
function cleanRound(draft) {
  const round = { id: draft.id, type: draft.type, note: draft.note || '', scoringVersion: SCORING_VERSION };
  if (draft.type === 'adjust') {
    round.adjustments = draft.adjustments.map(n => n === '' ? 0 : n);
    if (store.activeGame.rules.boltsEnabled && draft.adjustments.includes(0)) {
      round.adjustBolts = draft.adjustments.map(n => n === 0);
    }
  } else {
    round.dealer = draft.dealer;
    round.contractor = draft.contractor;
    round.bid = draft.bid;
    if (draft.type === 'play') {
      round.points = draft.points.slice();
      if (typeof draft.taken === 'boolean') {
        round.taken = draft.taken;
        round.points[draft.contractor] = null;
      }
      if (draft.aces !== undefined) round.aces = draft.aces;
    }
  }
  return round;
}
function playerFields(game) {
  const { type, contractor, dealer, points, adjustments } = roundDraft;
  const adjust = type === 'adjust';
  const order = game.players.map((_, i) => i);
  if (!adjust) order.unshift(...order.splice(contractor, 1));
  return order.map(i => {
    const name = esc(game.players[i]);
    const sitting = !adjust && game.players.length === 4 && dealer === i;
    const own = !adjust && contractor === i;
    const role = adjust ? 'Изменение очков' : sitting ? 'Сдаёт, пропускает' : own ? 'Заказчик' : 'Защитник';
    const id = (adjust ? 'adjust-' : 'points-') + i;
    const value = adjust ? adjustments[i] : points[i];
    const input = `<input id="${id}" name="${id}" type="number" inputmode="${adjust ? 'text' : 'numeric'}"
      min="${adjust ? -1000 : 0}" max="${adjust ? 1000 : MAX_DEAL}" step="1" placeholder="${own ? 'Очки' : '—'}"
      value="${Number.isFinite(value) ? value : ''}" ${sitting ? 'readonly aria-readonly="true"' : ''} ${adjust || own ? '' : 'required'} />`;
    const bolt = !sitting && game.rules.boltsEnabled ? `<button type="button" class="pick-bolt" id="auto-bolt-${i}"
      data-action="toggle-bolt" data-index="${i}" aria-label="Болт · ${name}" aria-pressed="false">${boltIcon}Болт</button>` : '';
    const actions = own ? `<div class="bid-actions" role="group" aria-label="Результат заказа · ${name}">
      <button type="button" class="bid-choice bid-yes" data-action="bid-result" data-taken="yes" aria-pressed="false">Взял<span aria-hidden="true"></span></button>
      <button type="button" class="bid-choice bid-no" data-action="bid-result" data-taken="no" aria-pressed="false">Не взял<span aria-hidden="true"></span></button>
      ${bolt}</div><p class="bid-tip" id="bid-tip" hidden></p>` : '';
    return `<div class="points-row${sitting ? ' sitting' : own ? ' contractor' : bolt ? ' with-bolt' : ''}" data-player="${i}">
      <label class="points-name" for="${id}">${name}<span class="points-role">${role}</span></label>
      <div class="points-entry">${input}${own ? '<button type="button" class="exact-contract" data-action="exact-contract">Ввести очки</button>' : bolt}</div>
      ${actions}</div>`;
  }).join('');
}

function aceField(game) {
  const choices = game.players.map((name, i) => game.players.length === 4 && roundDraft.dealer === i ? '' :
    `<option value="${i}" ${roundDraft.aces === i ? 'selected' : ''}>${esc(name)}</option>`).join('');
  return `<div class="field ace-field"><label for="aces">4 туза <strong>+${ACE_BONUS}</strong></label>
    <select name="aces" id="aces" aria-describedby="ace-hint"><option value="">Не было</option>${choices}</select>
    <p class="field-hint" id="ace-hint" role="status"></p></div>`;
}

function renderRoundForm() {
  const game = store.activeGame;
  const isAdjust = roundDraft.type === 'adjust';
  const editing = editRoundIndex >= 0;
  const legacyEdit = editing && roundDraft.scoringVersion !== SCORING_VERSION;
  const roundNumber = game.rounds.slice(0, editing ? editRoundIndex + 1 : game.rounds.length).filter(round => round.type !== 'adjust').length + (editing ? 0 : 1);
  const val = value => Number.isFinite(value) ? String(value) : '';
  showModal(`<form id="round-form" novalidate>${modalHeader(isAdjust ? 'Корректировка счёта' : `${editing ? 'Исправить сдачу' : 'Сдача'} № ${roundNumber}`, isAdjust ? 'Поправка не меняет сдающего и не расходует ход на бочке.' : 'Выберите заказчика и укажите сумму заказа.')}<div class="modal-body"><div id="form-errors" class="error-box" role="alert"></div>${editing ? `<div class="note-edit">При сохранении пересчитаются все последующие сдачи, болты и бочка.${legacyEdit ? ' Для этой записи применятся новые правила бочки и болтов.' : ''}</div>` : ''}
    ${!isAdjust ? `<div class="segmented" aria-label="Тип сдачи"><button type="button" class="${roundDraft.type === 'play' ? 'active' : ''}" data-action="round-type" data-type="play" ${editing && game.rounds[editRoundIndex].type === 'adjust' ? 'disabled' : ''}>Сыграли</button><button type="button" class="${roundDraft.type === 'rospis' ? 'active' : ''}" data-action="round-type" data-type="rospis">Роспись</button></div><div class="form-row"><div class="field"><label for="contractor">Кто заказывал</label><select id="contractor" name="contractor">${game.players.map((name, index) => game.players.length === 4 && index === roundDraft.dealer ? '' : `<option value="${index}" ${roundDraft.contractor === index ? 'selected' : ''}>${esc(name)}</option>`).join('')}</select></div><div class="field"><label for="bid">Заказ</label><input id="bid" name="bid" type="number" inputmode="numeric" min="100" max="${MAX_DEAL}" step="5" value="${val(roundDraft.bid)}" required /></div></div>` : `<div class="field-tip">Для поправки введите, например, −50 или 100. Пустое поле оставит счёт без изменений. ${game.rules.boltsEnabled ? 'Чтобы поставить болт, нажмите «Болт» или введите 0.' : 'Болты выключены.'} Для смены сдающего используйте «Записать сдачу».</div>`}
    ${roundDraft.type === 'rospis' ? `<div class="field-tip">Заказчик теряет сумму заказа. Два защитника получают по половине заказа.${game.players.length === 4 ? ' Сдающий пропускает сдачу.' : ''} При росписи заказчика на бочке применяется штраф за падение вместо суммы заказа. Болты не меняются.</div>` : `${isAdjust ? '<p class="form-section-label">На сколько изменить счёт</p>' : ''}
      <div class="points-list" id="player-fields">${playerFields(game)}</div>${isAdjust ? '' : aceField(game)}`}
    <div id="round-preview" class="preview-panel" aria-live="polite" hidden></div><div class="field" style="margin-bottom:0"><label for="round-note">Заметка <span style="color:var(--muted);font-weight:400">· необязательно</span></label><input id="round-note" name="note" maxlength="200" autocomplete="off" placeholder="Чтобы вспомнить эту сдачу" value="${esc(roundDraft.note)}" /></div></div><div class="modal-actions"><button type="button" class="button button-quiet" data-action="close-modal">Отмена</button><button type="submit" class="button button-primary">${editing ? 'Сохранить изменения' : 'Записать результат'}</button></div></form>`);
  updateRoundPreview();
}
function chooseContract(taken) {
  if (roundDraft?.type !== 'play') return;
  readRoundForm();
  const index = roundDraft.contractor;
  const input = document.getElementById('points-' + index);
  input.value = '';
  delete input.dataset.previous;
  roundDraft.points[index] = NaN;
  roundDraft.taken = roundDraft.taken === taken ? undefined : taken;
  roundDraft.exact = taken === undefined;
  dialogDirty = true;
  updateRoundPreview();
  if (!input.hidden) input.focus();
}

function toggleBolt(index) {
  if (!['play', 'adjust'].includes(roundDraft?.type) || !store.activeGame.rules.boltsEnabled) return;
  const input = document.getElementById((roundDraft.type === 'play' ? 'points-' : 'adjust-') + index);
  if (!input || input.readOnly || (roundDraft.type === 'play' && roundDraft.aces === index)) return;
  if (input.value !== '' && input.valueAsNumber === 0) {
    input.value = input.dataset.previous || '';
    delete input.dataset.previous;
  } else {
    input.dataset.previous = input.value;
    input.value = '0';
  }
  if (roundDraft.type === 'play' && index === roundDraft.contractor) roundDraft.exact = !!input.value && input.value !== '0';
  dialogDirty = true;
  readRoundForm();
  updateRoundPreview();
  if (!input.hidden) input.focus();
}

function previewResults(game, row) {
  return game.players.map((name, i) => {
    const delta = row.deltas[i];
    const change = !delta && row.boltEvents[i] ? '' : `<strong class="${delta < 0 ? 'negative' : ''}">${signed(delta)}</strong> · `;
    return `<div class="preview-result" data-player="${i}"><span>${esc(name)}</span>
      <span class="preview-total">${change}всего ${fmt(row.scores[i])}${renderEvents(game.rules, row, i)}</span></div>`;
  }).join('');
}
function needsBarrelScore(game, round) {
  // A low winning bid alone doesn't tell us whether the player reached 120.
  return round.type === 'play' && round.taken === true && roundDraft.onBarrel[round.contractor]
    && Math.max(round.bid, round.aces === round.contractor ? ACE_BONUS : 0) < game.rules.target - game.rules.barrelAt;
}

function updatePlayFields(game, round) {
  const { contractor, bid, taken, aces } = round;
  const barrel = roundDraft.onBarrel[contractor];
  const input = document.getElementById('points-' + contractor);
  const bolt = game.rules.boltsEnabled && dealPoints(round, contractor) === 0;
  const clarify = needsBarrelScore(game, round);
  const exact = clarify || roundDraft.exact || Number.isFinite(round.points[contractor]);
  input.hidden = bolt || !exact;
  $('.exact-contract').hidden = !input.hidden;
  document.querySelectorAll('.bid-choice').forEach(button => {
    const yes = button.dataset.taken === 'yes';
    button.setAttribute('aria-pressed', String(taken === yes));
    button.querySelector('span').textContent = !barrel && Number.isInteger(bid) && bid >= 100 && bid <= MAX_DEAL && bid % 5 === 0
      ? signed(yes ? bid : -bid) : '';
  });
  const tip = $('#bid-tip');
  tip.textContent = clarify ? `Заказ ниже ${game.rules.target - game.rules.barrelAt}. Введите очки, чтобы проверить падение с бочки.`
    : taken === false && contractor === aces && bid <= ACE_BONUS ? 'Четыре туза уже покрывают заказ. Проверьте результат.' : '';
  tip.hidden = !tip.textContent;
  const hint = $('#ace-hint');
  if (aces === undefined) {
    hint.textContent = 'Введите очки за взятки и обычные марьяжи. Если объявили тузовый, выберите игрока выше.';
  } else {
    const base = round.points[aces];
    const detail = base === null ? 'Тузовый марьяж входит в набранные очки. К сумме заказа ещё 200 не прибавляем.'
      : Number.isFinite(base) ? `${fmt(base)} + ${ACE_BONUS} = ${fmt(dealPoints(round, aces))}`
      : `Введите очки без бонуса за четыре туза. Добавим ${ACE_BONUS} автоматически.`;
    hint.textContent = `${game.players[aces]} · ${detail}`;
  }
}

function updateRoundPreview() {
  if (!roundDraft) return;
  $('#form-errors').textContent = '';
  const game = store.activeGame;
  const base = { ...game, rounds: editRoundIndex < 0 ? game.rounds : game.rounds.slice(0, editRoundIndex) };
  const round = cleanRound(roundDraft);
  if (round.type === 'play') updatePlayFields(game, round);
  const values = round.type === 'adjust' ? roundDraft.adjustments : round.points;
  values?.forEach((value, i) => {
    const marker = document.getElementById('auto-bolt-' + i);
    if (!marker) return;
    marker.disabled = round.type === 'play' && round.aces === i;
    const isBolt = value === 0 && !marker.disabled;
    marker.setAttribute('aria-pressed', String(isBolt));
    const input = document.getElementById((round.type === 'play' ? 'points-' : 'adjust-') + i);
    if (round.type !== 'play' || i !== round.contractor) input.hidden = isBolt;
    if (isBolt && input === document.activeElement) marker.focus();
  });
  const box = $('#round-preview'); if (!box) return;
  if ((round.type === 'adjust' && roundDraft.adjustments.every(n => n === '')) || needsBarrelScore(game, round) || validateRound(base, round).length) { box.hidden = true; return; }
  const result = deriveGame({ ...base, rounds: [...base.rounds, round] });
  const row = result.rows.at(-1);
  box.hidden = false;
  box.innerHTML = `<p class="preview-title">После записи</p>${previewResults(game, row)}`;
}
function saveRound() {
  readRoundForm();
  const round = cleanRound(roundDraft), next = copy(store);
  if (needsBarrelScore(next.activeGame, round)) {
    showErrors([$('#bid-tip').textContent]);
    return;
  }
  if (round.type === 'play' && round.taken === undefined && !Number.isFinite(round.points[round.contractor])) {
    showErrors(['Выберите «Взял» или «Не взял» либо введите очки заказчика.']);
    return;
  }
  if (round.type === 'play') {
    const missing = round.points.findIndex((value, i) => i !== round.contractor && !Number.isFinite(value));
    if (missing >= 0) {
      const canBolt = next.activeGame.rules.boltsEnabled && round.aces !== missing;
      showErrors([`${next.activeGame.players[missing]} — введите очки${canBolt ? ' или нажмите «Болт»' : ''}.`]);
      return;
    }
  }
  if (round.type === 'adjust' && editRoundIndex < 0 && roundDraft.adjustments.every(n => n === '')) {
    showErrors(['Укажите изменение хотя бы для одного игрока.']);
    return;
  }
  if (editRoundIndex >= 0) next.activeGame.rounds[editRoundIndex] = round;
  else next.activeGame.rounds.push(round);
  const errors = validateGame(next.activeGame);
  if (errors.length) { showErrors(errors); return; }
  commit(next, editRoundIndex >= 0 ? 'Запись исправлена. Счёт пересчитан.' : 'Сдача записана');
}

function ruleField(label, name, value, min, max, hint = '') { return `<div class="field"><label for="rule-${name}">${label}</label><input type="number" inputmode="numeric" id="rule-${name}" name="${name}" value="${value}" min="${min}" max="${max}" step="1" />${hint ? `<span class="field-hint">${hint}</span>` : ''}</div>`; }
function openRules(rules = currentGame().rules, readOnly = false) {
  const game = currentGame();
  showModal(`<form id="rules-form" novalidate>${modalHeader('Домашние правила', 'Правила действуют для всех игроков.')}<div class="modal-body"><div id="form-errors" class="error-box" role="alert"></div><p class="static-tip">Номер бочки и ходы считаются отдельно для каждого игрока.${game.rounds.length && !readOnly ? ' При изменении настроек партия пересчитается. Для старых сдач сохранится прежний порядок ходов на бочке.' : ''}</p><fieldset ${readOnly ? 'disabled' : ''} style="border:0;padding:0;margin:20px 0 0;min-width:0"><div class="form-row">${ruleField('До скольких играем', 'target', rules.target, 100, 10000)}<div class="field"><label for="rule-rounding">Очки защитников</label><select id="rule-rounding" name="rounding">${[[5, 'Округлять до 5'], [10, 'Округлять до 10'], [1, 'Без округления']].map(([value, name]) => `<option value="${value}" ${rules.rounding === value ? 'selected' : ''}>${name}</option>`).join('')}</select></div></div><div class="rules-group"><label class="switch-row">Бочка<input type="checkbox" name="barrelEnabled" ${rules.barrelEnabled ? 'checked' : ''} /></label><div class="form-row">${ruleField('Порог бочки', 'barrelAt', rules.barrelAt, 1, 9999)}${ruleField('Попыток', 'barrelAttempts', rules.barrelAttempts, 1, 20)}</div><div class="form-row">${ruleField('Штраф за срыв', 'barrelPenalty', rules.barrelPenalty, 0, 1000)}<div class="field"><label for="rule-barrelAttemptMode">Когда идёт попытка</label><select id="rule-barrelAttemptMode" name="barrelAttemptMode"><option value="contract" ${rules.barrelAttemptMode === 'contract' ? 'selected' : ''}>При своём заказе</option><option value="everyRound" ${rules.barrelAttemptMode === 'everyRound' ? 'selected' : ''}>В каждой своей сдаче</option></select></div></div><p class="field-hint">На бочке нужно выполнить заказ и дойти до цели. Недобор или роспись заказчика сразу снимают с бочки. Когда все ходы потрачены, игрок тоже падает. За первые два падения списывается штраф, третье обнуляет счёт. Пропуск сдающего ход не расходует.</p></div><div class="rules-group"><label class="switch-row">Болты<input type="checkbox" name="boltsEnabled" ${rules.boltsEnabled ? 'checked' : ''} /></label><div class="form-row">${ruleField('Болтов до штрафа', 'boltEvery', rules.boltEvery, 1, 20)}${ruleField('Сколько списать', 'boltPenalty', rules.boltPenalty, 0, 1000)}</div><div class="field"><label for="rule-boltMode">Как считать болты</label><select id="rule-boltMode" name="boltMode"><option value="cumulative" ${rules.boltMode === 'cumulative' ? 'selected' : ''}>Накапливать за партию</option><option value="consecutive" ${rules.boltMode === 'consecutive' ? 'selected' : ''}>Только подряд</option></select></div><p class="field-hint">Нажатие «Болт» и ввод 0 равнозначны, в том числе для заказчика. Округление до нуля болта не даёт. При корректировке для болта тоже нужен выбор кнопкой или введённый ноль. Пустые поля, пропуск и роспись болта не дают. После штрафа счётчик обнуляется. Штраф может снять игрока с бочки.</p></div><div class="rules-group"><h3>Роспись</h3><p class="field-hint">У заказчика вычитается весь заказ. Каждый из двух защитников получает половину без округления. При заказе 200 заказчик теряет 200, а защитники получают по 100. Вчетвером сдающий пропускает сдачу. При росписи заказчика на бочке применяется штраф за падение вместо суммы заказа.</p></div>
    <div class="rules-group"><h3>Самосвал · 555 → 0</h3><p class="field-hint">Если после сдачи, штрафов или корректировки у игрока ровно 555 очков, его счёт обнуляется. Если он перескочил через 555, очки сохраняются.</p></div>
    ${game.rules.rospisReward !== undefined && game.rounds.some(round => round.scoringVersion === undefined) ? `<p class="static-tip">Сдачи до обновления сохранены по прежним правилам. В них защитникам при росписи начислялось по ${fmt(game.rules.rospisReward)}, а сброс на 555 не действовал.</p>` : ''}</fieldset><details><summary>Как считаются очки</summary><div class="rules-explanation"><ul><li>«Взял» прибавляет сумму заказа, «Не взял» её списывает. За ноль очков выберите «Болт». Кнопка «Ввести очки» позволяет проверить заказ автоматически.</li><li>Тузовый марьяж даёт 200 очков. Выберите объявившего игрока в поле «4 туза», и приложение само добавит бонус к его взяткам. Всего за сдачу можно набрать до 600 очков.</li><li>Защитникам начисляются набранные очки вместе с марьяжами, округлённые по выбранному правилу. Ровно половина шага округляется вверх.</li><li>При попадании на бочку счёт остаётся на её пороге.</li><li>На бочке очки защитника заморожены. Если заказчик набрал меньше, чем нужно до цели, он падает с бочки. Например, с 880 нужно набрать минимум 120 и выполнить заказ на недостающую сумму или выше.</li><li>Роспись не меняет счётчики болтов. Вчетвером сдающий не получает очки, болты и попытки.</li><li>Ручная корректировка тоже учитывает бочку. Исправление старой сдачи пересчитывает всю историю.</li><li>Золотой кон и особые бонусы сдающему можно записать корректировкой.</li></ul></div></details></div><div class="modal-actions">${readOnly ? '<button type="button" class="button button-primary" data-action="close-modal">Понятно</button>' : '<button type="button" class="button button-quiet" data-action="reset-rules">Начальные</button><button type="submit" class="button button-primary">Применить правила</button>'}</div></form>`);
}
function saveRules() {
  const data = new FormData($('#rules-form'));
  const rules = { ...store.activeGame.rules };
  for (const [key, value] of Object.entries(DEFAULT_RULES)) rules[key] = typeof value === 'boolean' ? data.get(key) === 'on' : typeof value === 'number' ? numeric(data.get(key)) : String(data.get(key));
  const next = copy(store); next.activeGame.rules = rules;
  const errors = validateGame(next.activeGame);
  if (errors.length) { showErrors(errors); return; }
  commit(next, 'Правила сохранены. Счёт пересчитан.');
}

function exportData() {
  const time = new Date().toISOString();
  const payload = { format: 'tysyacha-backup', version: 1, exportedAt: time, activeGame: store.activeGame, games: store.games };
  downloadText(JSON.stringify(payload, null, 2), `tysyacha-${time.slice(0, 10)}.json`);
  if (!recoveryRaw) { const next = copy(store); next.lastBackupAt = time; if (persist(next)) render(); }
  toast('Копия подготовлена. Сохраните файл в надёжном месте.');
}
function downloadText(text, name) {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json;charset=utf-8' }));
  const link = document.createElement('a'); link.href = url; link.download = name; document.body.append(link); link.click(); link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
async function prepareImport(file) {
  if (!file) return;
  if (file.size > 10 * 1024 * 1024) { toast('Файл слишком большой. Максимум — 10 МБ.', true); return; }
  try {
    const parsed = JSON.parse(await file.text());
    if (parsed.format !== 'tysyacha-backup') throw new Error('Выберите резервную копию, скачанную из «Тысячи».');
    const errors = validateStore(parsed); if (errors.length) throw new Error(errors[0]);
    showModal(`${modalHeader('Восстановить партии?', 'Сначала проверили файл — его можно прочитать.')}<div class="modal-body"><div id="form-errors" class="error-box" role="alert"></div><p class="destructive-note">В файле ${parsed.games.length + 1} ${parsed.games.length === 0 ? 'партия' : 'партий'}. Откроется партия игроков: ${parsed.activeGame.players.map(esc).join(', ')}.</p><div class="field-tip" style="margin-top:18px">Остальные ваши партии сохранятся. Партии с тем же идентификатором заменятся версиями из файла.</div></div><div class="modal-actions"><button class="button button-quiet" data-action="close-modal">Отмена</button><button class="button button-primary" data-action="import-confirm">Восстановить</button></div>`);
    importDraft = parsed;
  } catch (error) { toast(error instanceof SyntaxError ? 'Файл не удалось прочитать. Нужна резервная копия в формате JSON.' : error.message, true); }
}
function confirmImport() {
  if (!importDraft) return;
  const archived = new Map();
  for (const game of [...store.games, ...(store.activeGame.rounds.length ? [store.activeGame] : []), ...importDraft.games]) archived.set(game.id, game);
  archived.delete(importDraft.activeGame.id);
  if (archived.size > 200) { showErrors(['После объединения получилось больше 200 партий. Сначала сохраните копию и освободите место в истории.']); return; }
  const next = { version: 1, activeGame: copy(importDraft.activeGame), games: [...archived.values()].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)), lastBackupAt: store.lastBackupAt };
  currentView = 'game'; archiveId = null;
  stopSharing();
  commit(next, 'Партии восстановлены', { discardRecovery: true });
}
function resumeGame(id) {
  const game = store.games.find(item => item.id === id); if (!game) return;
  askConfirm('Вернуть партию к столу?', 'Текущая партия сохранится в истории. Вы сможете продолжить выбранную игру или исправить её записи.', 'Продолжить', () => {
    const next = copy(store);
    next.games = next.games.filter(item => item.id !== id);
    if (next.activeGame.rounds.length) next.games.unshift({ ...next.activeGame, archivedAt: new Date().toISOString() });
    next.activeGame = copy(game); delete next.activeGame.archivedAt;
    archiveId = null; currentView = 'game';
    commit(next, 'Партия снова за столом');
  });
}
function showRoundDetails(id) {
  const game = currentGame(), row = deriveGame(game).rows.find(item => item.id === id); if (!row) return;
  showModal(`${modalHeader('Запись в журнале')}<div class="modal-body"><div class="preview-panel">${previewResults(game, row)}</div>${row.round.note ? `<p class="static-tip">${esc(row.round.note)}</p>` : ''}</div><div class="modal-actions"><button class="button button-primary" data-action="close-modal">Понятно</button></div>`);
}
async function showInstall() {
  try { if (await installApp()) return; } catch { /* Safari uses the instructions below. */ }
  const pwa = getPwaState();
  showModal(`${modalHeader('«Тысяча» всегда под рукой', 'Добавьте иконку на главный экран.')}<div class="modal-body"><div class="install-illustration" aria-hidden="true">♠</div>${pwa.standalone ? '<div class="field-tip">Приложение уже открыто с главного экрана.</div>' : ''}<h3>На iPhone и iPad</h3><ol class="install-steps"><li>Откройте эту ссылку в Safari.</li><li>Нажмите «Поделиться», затем «На экран “Домой”».</li><li>Включите «Открыть как веб-приложение», если есть такой пункт, и нажмите «Добавить».</li></ol><h3>На Android</h3><p class="static-tip" style="margin-top:8px">Откройте меню Chrome и выберите «Установить приложение» или «Добавить на главный экран».</p><div class="field-tip" style="margin-top:20px">${pwa.ready ? 'Файлы загружены — счётчик готов работать без интернета.' : 'Для первого запуска нужен интернет. Дождитесь надписи «Готово без интернета» внизу экрана.'} Результаты остаются на устройстве. Чтобы перенести историю, скачайте её копию.</div></div><div class="modal-actions"><button class="button button-primary" data-action="close-modal">Понятно</button></div>`);
}
function updatePwa(state) {
  const node = $('#pwa-status');
  const text = state.ready ? state.online ? 'Готово без интернета' : 'Работаем без интернета' : state.failed ? 'Офлайн-режим пока не готов' : !state.supported ? 'Откройте в Safari или Chrome' : 'Подготовка офлайн-режима';
  node.innerHTML = icon(state.ready ? state.online ? 'check-circle' : 'offline' : 'wifi') + text;
  node.className = `footer-button${state.ready ? ' ready' : state.failed ? ' error' : ''}`;
  $('#update-banner').hidden = !state.updateAvailable;
  $('.install-top').hidden = state.standalone;
}

document.addEventListener('click', event => {
  const viewButton = event.target.closest('[data-view]');
  if (viewButton) { currentView = viewButton.dataset.view; archiveId = null; render(); return; }
  const target = event.target.closest('[data-action]'); if (!target || target.disabled) return;
  const action = target.dataset.action;
  if (action === 'close-modal') closeModal();
  else if (action === 'new-game') openSetup('new');
  else if (action === 'players') openSetup('edit');
  else if (action === 'player-count') { readSetup(); setupDraft.count = Number(target.dataset.count); renderSetup(); dialogDirty = true; }
  else if (action === 'add-round') openRound();
  else if (action === 'adjust') openRound(null, 'adjust');
  else if (action === 'edit-round') openRound(target.dataset.id);
  else if (action === 'round-details') showRoundDetails(target.dataset.id);
  else if (action === 'bid-result') chooseContract(target.dataset.taken === 'yes');
  else if (action === 'exact-contract') chooseContract(undefined);
  else if (action === 'toggle-bolt') toggleBolt(target.dataset.index);
  else if (action === 'round-type') { readRoundForm(); roundDraft.type = target.dataset.type; renderRoundForm(); dialogDirty = true; }
  else if (action === 'rules') openRules(currentGame().rules, target.dataset.readonly === 'true');
  else if (action === 'reset-rules') { openRules({ ...DEFAULT_RULES }); dialogDirty = true; }
  else if (action === 'undo') askConfirm('Отменить последнюю запись?', 'Счёт, болты, бочка и очередь сдающего вернутся к состоянию перед этой записью.', 'Отменить запись', () => { const next = copy(store); next.activeGame.rounds.pop(); commit(next, 'Последняя запись отменена'); });
  else if (action === 'confirm') { const actionToRun = confirmAction; confirmAction = null; actionToRun?.(); }
  else if (action === 'export') exportData();
  else if (action === 'recover-download') downloadText(recoveryRaw || '{}', 'tysyacha-original-recovery.json');
  else if (action === 'import') $('#import-file').click();
  else if (action === 'import-confirm') confirmImport();
  else if (action === 'view-game') { archiveId = target.dataset.id === store.activeGame.id ? null : target.dataset.id; currentView = 'game'; render(); window.scrollTo({ top: 0 }); }
  else if (action === 'resume') resumeGame(target.dataset.id);
  else if (action === 'delete-game') askConfirm('Удалить эту партию?', 'Она исчезнет из истории на этом устройстве. Восстановить её получится только из скачанной резервной копии.', 'Удалить партию', () => { const next = copy(store); next.games = next.games.filter(game => game.id !== target.dataset.id); commit(next, 'Партия удалена'); }, true);
  else if (action === 'show-share') showSharing();
  else if (action === 'start-share') startSharing(target);
  else if (action === 'share-copy') copyInvitation();
  else if (action === 'share-send') sendInvitation();
  else if (action === 'stop-share') { stopSharing(); closeModal(true); toast('Показ остановлен'); }
  else if (action === 'install') showInstall();
  else if (action === 'update') {
    if (storageIssue) { toast('Сначала скачайте резервную копию: сейчас браузер не сохраняет партию. Обновление отложено.', true); return; }
    askConfirm('Установить обновление?', 'Сохранённые партии останутся на месте. Страница перезагрузится. Сначала запишите текущую сдачу, если ещё не успели.', 'Обновить', () => prepareUpdate());
  }
});
document.addEventListener('submit', event => {
  if (!['setup-form', 'round-form', 'rules-form'].includes(event.target.id)) return;
  event.preventDefault();
  if (event.target.id === 'setup-form') saveSetup();
  else if (event.target.id === 'round-form') saveRound();
  else if (event.target.id === 'rules-form') saveRules();
});
document.addEventListener('input', event => {
  if (modal.contains(event.target)) dialogDirty = true;
  if (event.target.closest('#round-form')) {
    readRoundForm();
    if (event.target.name === 'contractor' && roundDraft.type === 'play') $('#player-fields').innerHTML = playerFields(store.activeGame);
    if (event.target.name === 'points-' + roundDraft.contractor) roundDraft.exact = true;
    updateRoundPreview();
  }
});
$('#import-file').addEventListener('change', event => { const file = event.target.files?.[0]; event.target.value = ''; prepareImport(file); });
modal.addEventListener('cancel', event => { event.preventDefault(); closeModal(); });
modal.addEventListener('click', event => { if (event.target === modal) { const rect = modal.getBoundingClientRect(); if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) closeModal(); } });
window.addEventListener('pwa:status', event => updatePwa(event.detail));
window.addEventListener('hashchange', () => { if (location.hash === '#game') { currentView = 'game'; archiveId = null; render(); } });
window.addEventListener('storage', event => {
  if (event.key !== STORAGE_KEY || !event.newValue || modal.open) return;
  try { const next = JSON.parse(event.newValue); if (!validateStore(next).length) { store = next; loadedRevision = next.revision ?? null; render(); toast('Счёт обновлён из другого окна'); } } catch { /* Keep the last valid state visible. */ }
});
render();
if (!storageIssue && loadedRevision === null) { persist(copy(store)); render(); }
