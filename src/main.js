import { invoke } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import './styles.css';

const appRoot = document.querySelector('#app');
const currentWindow = getCurrentWindow();
const label = currentWindow.label;
let didRestoreWindows = false;

function escapeHtml(value = '') {
  return String(value).replace(/[&<>"']/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[char]);
}

function notify(message, type = 'info') {
  const host = document.querySelector('#toast-host') || (() => {
    const node = document.createElement('div');
    node.id = 'toast-host';
    document.body.append(node);
    return node;
  })();
  const toast = document.createElement('div');
  toast.className = `toast toast-${type}`;
  toast.textContent = message;
  host.append(toast);
  window.setTimeout(() => toast.remove(), 4800);
}

async function boot() {
  try {
    if (label.startsWith('screen-')) {
      const screenIndex = Number(label.slice('screen-'.length));
      await renderScreen(Number.isFinite(screenIndex) ? screenIndex : 0);
    } else {
      await renderDashboard();
    }
  } catch (error) {
    appRoot.innerHTML = `
      <main class="fatal-error">
        <div class="brand-mark">NV</div>
        <h1>Не удалось запустить NewVision</h1>
        <p>${escapeHtml(error?.message || error)}</p>
        <button class="button button-primary" id="retry-boot">Повторить</button>
      </main>`;
    document.querySelector('#retry-boot')?.addEventListener('click', boot);
  }
}

async function renderDashboard() {
  const [snapshot, monitors] = await Promise.all([
    invoke('get_app_snapshot'),
    invoke('list_monitors')
  ]);

  if (!didRestoreWindows) {
    didRestoreWindows = true;
    // Never auto-open borderless monitor windows while there are no cameras.
    if (snapshot.cameras.length > 0 && snapshot.selected_monitors.length > 0) {
      invoke('open_monitor_windows', { monitorIndices: snapshot.selected_monitors }).catch((error) => {
        notify(error?.message || String(error), 'warning');
      });
    }
  }

  // Do not preselect the primary monitor: its borderless screen window would
  // cover the dashboard that launched it.
  const selected = new Set(snapshot.selected_monitors);

  appRoot.innerHTML = `
    <div class="dashboard-shell">
      <header class="topbar dashboard-topbar">
        <div class="brand-lockup">
          <div class="brand-mark">NV</div>
          <div><div class="brand-name">NewVision</div><div class="brand-subtitle">IP camera monitor</div></div>
        </div>
        <div class="topbar-actions">
          <div id="relay-state" class="status-pill ${snapshot.relay_ready ? 'status-online' : 'status-offline'}">
            <span class="status-dot"></span>
            ${snapshot.relay_ready ? 'Видеосервер активен' : 'Видеосервер недоступен'}
          </div>
          <button class="button button-primary" id="open-camera-modal"><span class="button-plus">＋</span> Добавить камеру</button>
        </div>
      </header>

      <main class="dashboard-content">
        <section class="welcome-row">
          <div>
            <div class="eyebrow">СИСТЕМА ВИДЕОНАБЛЮДЕНИЯ</div>
            <h1>Панель управления</h1>
            <p>Настройте камеры и откройте независимые раскладки на нужных мониторах.</p>
          </div>
          <div class="summary-card">
            <span class="summary-number">${snapshot.cameras.length}</span>
            <span class="summary-label">${snapshot.cameras.length === 1 ? 'камера сохранена' : 'камер сохранено'}</span>
          </div>
        </section>

        <section class="panel monitor-panel">
          <div class="panel-heading">
            <div>
              <div class="eyebrow">РАЗМЕЩЕНИЕ</div>
              <h2>Мониторы</h2>
              <p>Окна без рамки занимают весь выбранный экран. Если выбрать основной монитор, окно перекроет эту панель.</p>
            </div>
            <button class="button button-primary" id="open-displays" ${snapshot.cameras.length === 0 ? 'disabled title="Сначала добавьте хотя бы одну камеру"' : ''}>Открыть выбранные экраны <span aria-hidden="true">↗</span></button>
          </div>
          <div class="monitor-list" id="monitor-list">
            ${monitors.map((monitor) => `
              <label class="monitor-option ${selected.has(monitor.index) ? 'is-selected' : ''}">
                <input type="checkbox" data-monitor-index="${monitor.index}" ${selected.has(monitor.index) ? 'checked' : ''} />
                <span class="monitor-glyph"><span></span></span>
                <span class="monitor-copy">
                  <strong>${escapeHtml(monitor.name)}</strong>
                  <small>${monitor.width} × ${monitor.height} · ${Math.round(monitor.scale_factor * 100)}%</small>
                </span>
                <span class="monitor-check">✓</span>
              </label>`).join('') || '<div class="empty-state">Мониторы не обнаружены.</div>'}
          </div>
          <div class="panel-footnote">${snapshot.cameras.length === 0 ? 'Сначала добавьте хотя бы одну камеру. Пустые экранные окна не открываются.' : 'Раскладка каждого монитора запоминается отдельно. Закрыть экранное окно можно кнопкой × в его верхней панели.'}</div>
        </section>

        <section class="panel cameras-panel">
          <div class="panel-heading camera-heading">
            <div>
              <div class="eyebrow">БИБЛИОТЕКА УСТРОЙСТВ</div>
              <h2>Камеры</h2>
              <p>Сохранённые устройства доступны для добавления в любую экранную сетку.</p>
            </div>
            <span class="subtle-counter">${snapshot.cameras.length} / без ограничения</span>
          </div>
          <div class="camera-list" id="camera-list">
            ${snapshot.cameras.map((camera) => cameraRow(camera)).join('') || `
              <div class="empty-state camera-empty">
                <div class="empty-camera-icon">◎</div>
                <strong>Пока нет камер</strong>
                <span>Добавьте первую камеру Yoosee по IP-адресу в сети Radmin VPN.</span>
                <button class="button button-secondary" id="empty-add-camera">Добавить камеру</button>
              </div>`}
          </div>
        </section>

        <footer class="dashboard-footer">
          <span>NewVision 0.1.0</span>
          <span>Потоки: RTSP → go2rtc → WebRTC / MSE</span>
          <button class="text-button" id="refresh-state">Обновить статус</button>
        </footer>
      </main>

      <dialog class="camera-dialog" id="camera-dialog">
        <form class="dialog-card" id="camera-form">
          <div class="dialog-heading">
            <div><div class="eyebrow">НОВОЕ УСТРОЙСТВО</div><h2>Добавить камеру</h2></div>
            <button type="button" class="icon-button" id="close-camera-dialog" aria-label="Закрыть">×</button>
          </div>
          <label class="field"><span>Название</span><input name="name" maxlength="80" placeholder="Например, Вход во двор" required /></label>
          <div class="field-row">
            <label class="field"><span>IP-адрес (Radmin VPN)</span><input name="ip" placeholder="26.123.45.67" required /></label>
            <label class="field port-field"><span>RTSP-порт</span><input name="port" type="number" min="1" max="65535" value="554" required /></label>
          </div>
          <label class="field"><span>Пароль RTSP</span><input name="password" type="password" autocomplete="new-password" placeholder="Пароль камеры" /></label>
          <div class="dialog-note"><span class="note-icon">i</span><span>Логин RTSP фиксирован: <b>admin</b>. NewVision создаст потоки <code>/onvif2</code> и <code>/onvif1</code>. Пароль хранится локально в config.json.</span></div>
          <div class="dialog-error" id="camera-form-error" hidden></div>
          <div class="dialog-actions">
            <button type="button" class="button button-ghost" id="cancel-camera-dialog">Отмена</button>
            <button type="submit" class="button button-primary" id="save-camera-button">Сохранить камеру</button>
          </div>
        </form>
      </dialog>
    </div>`;

  const openDialog = () => document.querySelector('#camera-dialog').showModal();
  document.querySelector('#open-camera-modal')?.addEventListener('click', openDialog);
  document.querySelector('#empty-add-camera')?.addEventListener('click', openDialog);
  document.querySelector('#close-camera-dialog').addEventListener('click', () => document.querySelector('#camera-dialog').close());
  document.querySelector('#cancel-camera-dialog').addEventListener('click', () => document.querySelector('#camera-dialog').close());

  document.querySelectorAll('[data-monitor-index]').forEach((input) => {
    input.addEventListener('change', () => {
      const card = input.closest('.monitor-option');
      card.classList.toggle('is-selected', input.checked);
      if (input.checked) selected.add(Number(input.dataset.monitorIndex));
      else selected.delete(Number(input.dataset.monitorIndex));
    });
  });

  document.querySelector('#open-displays').addEventListener('click', async () => {
    const button = document.querySelector('#open-displays');
    button.disabled = true;
    try {
      if (!snapshot.cameras.length) throw new Error('Сначала добавьте хотя бы одну камеру.');
      if (!selected.size) throw new Error('Выберите хотя бы один монитор.');
      const opened = await invoke('open_monitor_windows', { monitorIndices: [...selected].sort((a, b) => a - b) });
      notify(`Открыто окон: ${opened.length}`, 'success');
    } catch (error) {
      notify(error?.message || String(error), 'error');
    } finally {
      button.disabled = false;
    }
  });

  document.querySelector('#camera-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const button = document.querySelector('#save-camera-button');
    const errorBox = document.querySelector('#camera-form-error');
    const values = new FormData(form);
    button.disabled = true;
    button.textContent = 'Сохраняем…';
    errorBox.hidden = true;

    try {
      const result = await invoke('add_camera', {
        input: {
          name: String(values.get('name') || '').trim(),
          ip: String(values.get('ip') || '').trim(),
          port: Number(values.get('port')),
          password: String(values.get('password') || '')
        }
      });
      document.querySelector('#camera-dialog').close();
      if (result.warning) notify(result.warning, 'warning');
      else notify(`Камера «${result.camera.name}» добавлена`, 'success');
      await renderDashboard();
    } catch (error) {
      errorBox.textContent = error?.message || String(error);
      errorBox.hidden = false;
    } finally {
      button.disabled = false;
      button.textContent = 'Сохранить камеру';
    }
  });

  document.querySelectorAll('[data-delete-camera]').forEach((button) => {
    button.addEventListener('click', async () => {
      const cameraId = button.dataset.deleteCamera;
      const name = button.dataset.cameraName;
      if (!window.confirm(`Удалить «${name}» из библиотеки? Она также будет удалена из всех раскладок.`)) return;
      try {
        await invoke('delete_camera', { cameraId });
        notify('Камера удалена', 'success');
        await renderDashboard();
      } catch (error) {
        notify(error?.message || String(error), 'error');
      }
    });
  });

  document.querySelector('#refresh-state').addEventListener('click', async () => {
    const ready = await invoke('go2rtc_status');
    const pill = document.querySelector('#relay-state');
    pill.className = `status-pill ${ready ? 'status-online' : 'status-offline'}`;
    pill.innerHTML = `<span class="status-dot"></span>${ready ? 'Видеосервер активен' : 'Видеосервер недоступен'}`;
    notify(ready ? 'go2rtc отвечает' : 'go2rtc пока недоступен', ready ? 'success' : 'warning');
  });
}

function cameraRow(camera) {
  return `
    <article class="camera-row">
      <div class="camera-device-icon">◎</div>
      <div class="camera-main-copy">
        <strong>${escapeHtml(camera.name)}</strong>
        <span>${escapeHtml(camera.ip)}:${camera.port}</span>
      </div>
      <div class="camera-stream-tags"><span>SUB</span><span>HD</span></div>
      <button class="icon-button danger-icon" data-delete-camera="${escapeHtml(camera.id)}" data-camera-name="${escapeHtml(camera.name)}" title="Удалить камеру" aria-label="Удалить камеру">×</button>
    </article>`;
}

let playerScriptPromise = null;

async function ensureVideoRtcScript(go2rtcUrl) {
  if (customElements.get('video-stream')) return;
  if (playerScriptPromise) return playerScriptPromise;

  playerScriptPromise = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.type = 'module';
    script.src = `${go2rtcUrl.replace(/\/$/, '')}/video-stream.js`;
    script.onload = () => resolve();
    script.onerror = () => reject(new Error('Не удалось загрузить video-stream.js из go2rtc'));
    document.head.append(script);
  }).catch((error) => {
    playerScriptPromise = null;
    throw error;
  });
  return playerScriptPromise;
}

function streamUrl(go2rtcUrl, streamName) {
  const base = `${go2rtcUrl.replace(/\/$/, '')}/`;
  return new URL(`api/ws?src=${encodeURIComponent(streamName)}`, base);
}

function createRetryingPlayer(host, streamName, go2rtcUrl, offlineLayer, options = {}) {
  let disposed = false;
  let player = null;
  let lastFrameAt = Date.now();
  let retryAt = 0;
  let connectionFailed = false;
  const timeoutMs = options.timeoutMs ?? 12000;
  const retryMs = options.retryMs ?? 5000;

  const markAlive = () => {
    if (disposed) return;
    lastFrameAt = Date.now();
    retryAt = 0;
    connectionFailed = false;
    if (offlineLayer) offlineLayer.hidden = true;
  };

  const markFailed = () => {
    if (disposed) return;
    connectionFailed = true;
    lastFrameAt = Math.min(lastFrameAt, Date.now() - timeoutMs - 1);
  };

  const mount = async () => {
    if (disposed) return;
    if (player) {
      player.remove();
      player = null;
    }
    lastFrameAt = Date.now();
    connectionFailed = false;

    try {
      await ensureVideoRtcScript(go2rtcUrl);
      if (disposed) return;
      const element = document.createElement('video-stream');
      element.mode = 'webrtc,mse';
      element.background = true;
      element.style.width = '100%';
      element.style.height = '100%';
      element.src = streamUrl(go2rtcUrl, streamName);
      element.addEventListener('error', markFailed);
      host.replaceChildren(element);
      player = element;

      let attempts = 0;
      const bindVideoEvents = () => {
        if (disposed || player !== element) return;
        const video = element.video || element.querySelector('video');
        if (video) {
          video.autoplay = true;
          video.muted = true;
          video.playsInline = true;
          video.addEventListener('loadeddata', markAlive);
          video.addEventListener('playing', markAlive);
          video.addEventListener('timeupdate', markAlive);
          video.addEventListener('stalled', markFailed);
          video.addEventListener('emptied', markFailed);
          video.addEventListener('ended', markFailed);
          video.addEventListener('error', markFailed);
          return;
        }
        if (attempts++ < 35) window.setTimeout(bindVideoEvents, 150);
      };
      bindVideoEvents();
    } catch (error) {
      markFailed();
      if (offlineLayer) offlineLayer.querySelector('.offline-title').textContent = 'Камера не в сети';
    }
  };

  const timer = window.setInterval(() => {
    if (disposed) return;
    const now = Date.now();
    if (!retryAt && (connectionFailed || now - lastFrameAt > timeoutMs)) {
      retryAt = now + retryMs;
      if (offlineLayer) offlineLayer.hidden = false;
    }
    if (retryAt) {
      const remaining = Math.max(0, Math.ceil((retryAt - now) / 1000));
      const countdown = offlineLayer?.querySelector('.offline-countdown');
      if (countdown) countdown.textContent = `Повторное подключение через ${remaining} с`;
      if (remaining === 0) {
        retryAt = 0;
        mount();
      }
    }
  }, 1000);

  mount();
  return {
    dispose() {
      disposed = true;
      window.clearInterval(timer);
      if (player) player.remove();
      player = null;
      host.replaceChildren();
    }
  };
}

async function renderScreen(screenIndex) {
  let snapshot = await invoke('get_app_snapshot');
  const camerasById = new Map(snapshot.cameras.map((camera) => [camera.id, camera]));
  let layout = [...(snapshot.layouts[String(screenIndex)] || [])].filter((id) => camerasById.has(id));
  let gridPlayers = [];
  let fullscreenPlayer = null;
  let fullscreenCameraId = null;

  appRoot.innerHTML = `
    <div class="screen-shell">
      <header class="screen-toolbar">
        <div class="screen-brand"><span class="brand-mark small-mark">NV</span><div><strong>NewVision</strong><small>Экран ${screenIndex + 1}</small></div></div>
        <div class="screen-toolbar-center">
          <label class="screen-camera-select"><span>Добавить камеру</span>
            <select id="screen-camera-select"><option value="">Выберите камеру…</option>
              ${snapshot.cameras.filter((camera) => !layout.includes(camera.id)).map((camera) => `<option value="${escapeHtml(camera.id)}">${escapeHtml(camera.name)}</option>`).join('')}
            </select>
          </label>
          <button class="button button-primary button-compact" id="screen-add-camera">＋ Добавить</button>
        </div>
        <div class="screen-toolbar-actions">
          <div class="status-pill ${snapshot.relay_ready ? 'status-online' : 'status-offline'}" id="screen-relay-state"><span class="status-dot"></span>${snapshot.relay_ready ? 'Система активна' : 'Нет связи с go2rtc'}</div>
          <button class="button button-quiet button-compact" id="toggle-window-fullscreen" title="Переключить полноэкранный режим">⛶</button>
          <button class="button button-quiet button-compact" id="close-screen-window" title="Закрыть окно">×</button>
        </div>
      </header>
      <main class="screen-main">
        <section class="adaptive-grid" id="adaptive-grid"></section>
        <div class="grid-empty" id="grid-empty" ${layout.length ? 'hidden' : ''}>
          <div class="empty-camera-icon">◎</div>
          <strong>На этом экране пока нет камер</strong>
          <span>Выберите устройство в верхней панели или добавьте его в библиотеку.</span>
        </div>
      </main>
      <div class="fullscreen-viewer" id="fullscreen-viewer" hidden>
        <div class="fullscreen-toolbar"><strong id="fullscreen-camera-name"></strong><span>HD · основной поток</span><button class="button button-quiet" id="exit-camera-fullscreen">Вернуться к сетке&nbsp; Esc</button></div>
        <div class="fullscreen-stage" id="fullscreen-stage">
          <div class="fullscreen-video-host" id="fullscreen-video-host"></div>
          <div class="offline-layer" id="fullscreen-offline" hidden><strong class="offline-title">Камера не в сети</strong><span class="offline-countdown">Повторное подключение через 5 с</span></div>
        </div>
      </div>
    </div>`;

  const grid = document.querySelector('#adaptive-grid');
  const emptyState = document.querySelector('#grid-empty');
  const fullscreenViewer = document.querySelector('#fullscreen-viewer');
  const fullscreenStage = document.querySelector('#fullscreen-video-host');
  const fullscreenOffline = document.querySelector('#fullscreen-offline');

  async function persistLayout() {
    await invoke('save_screen_layout', { screenIndex, cameraIds: layout });
  }

  function updateAddOptions() {
    const select = document.querySelector('#screen-camera-select');
    const available = snapshot.cameras.filter((camera) => !layout.includes(camera.id));
    select.innerHTML = `<option value="">Выберите камеру…</option>${available.map((camera) => `<option value="${escapeHtml(camera.id)}">${escapeHtml(camera.name)}</option>`).join('')}`;
    document.querySelector('#screen-add-camera').disabled = available.length === 0;
  }

  function disposeGridPlayers() {
    for (const player of gridPlayers) player.dispose();
    gridPlayers = [];
  }

  function bestGridShape(count, width, height, gap = 12) {
    if (!count) return { columns: 1, rows: 1, tileWidth: 0, tileHeight: 0 };
    let best = null;
    for (let columns = 1; columns <= count; columns++) {
      const rows = Math.ceil(count / columns);
      const availableWidth = Math.max(1, width - gap * (columns - 1));
      const availableHeight = Math.max(1, height - gap * (rows - 1));
      const tileWidth = Math.min(availableWidth / columns, (availableHeight / rows) * (16 / 9));
      const tileHeight = tileWidth * 9 / 16;
      const area = tileWidth * tileHeight;
      const emptyCells = columns * rows - count;
      const score = area + columns * 0.001 - emptyCells * 0.01;
      if (!best || score > best.score) best = { columns, rows, tileWidth, tileHeight, score };
    }
    return best;
  }

  function updateGridDimensions() {
    const count = layout.length;
    if (!count) return;
    const bounds = grid.getBoundingClientRect();
    const gap = 12;
    const shape = bestGridShape(count, bounds.width, bounds.height, gap);
    grid.style.gridTemplateColumns = `repeat(${shape.columns}, ${shape.tileWidth.toFixed(2)}px)`;
    grid.style.gridAutoRows = `${shape.tileHeight.toFixed(2)}px`;
  }

  function createTile(camera) {
    const tile = document.createElement('article');
    tile.className = 'camera-tile';
    tile.innerHTML = `
      <div class="tile-header"><span class="tile-name">${escapeHtml(camera.name)}</span><span class="tile-quality">SUB</span></div>
      <div class="tile-video-surface" role="button" tabindex="0" aria-label="Развернуть ${escapeHtml(camera.name)}">
        <div class="video-host"></div>
        <div class="offline-layer" hidden><strong class="offline-title">Камера не в сети</strong><span class="offline-countdown">Повторное подключение через 5 с</span></div>
        <span class="tile-expand-hint">Развернуть ↗</span>
      </div>
      <button class="tile-remove" title="Убрать из этой сетки" aria-label="Убрать камеру">×</button>`;

    const host = tile.querySelector('.video-host');
    const offline = tile.querySelector('.offline-layer');
    const player = createRetryingPlayer(host, camera.low_stream, snapshot.go2rtc_url, offline);
    gridPlayers.push(player);

    const open = () => openFullscreen(camera);
    tile.querySelector('.tile-video-surface').addEventListener('click', open);
    tile.querySelector('.tile-video-surface').addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        open();
      }
    });
    tile.querySelector('.tile-remove').addEventListener('click', async (event) => {
      event.stopPropagation();
      const previousLayout = [...layout];
      layout = layout.filter((id) => id !== camera.id);
      try {
        await persistLayout();
        renderGrid();
        updateAddOptions();
      } catch (error) {
        layout = previousLayout;
        notify(error?.message || String(error), 'error');
      }
    });
    return tile;
  }

  function renderGrid() {
    disposeGridPlayers();
    grid.innerHTML = '';
    emptyState.hidden = layout.length > 0;
    grid.hidden = layout.length === 0;
    if (!layout.length) {
      grid.style.gridTemplateColumns = '';
      grid.style.gridAutoRows = '';
      return;
    }
    const fragment = document.createDocumentFragment();
    for (const id of layout) {
      const camera = camerasById.get(id);
      if (camera) fragment.append(createTile(camera));
    }
    grid.append(fragment);
    updateGridDimensions();
  }

  function closeFullscreen() {
    if (!fullscreenCameraId) return;
    fullscreenPlayer?.dispose();
    fullscreenPlayer = null;
    fullscreenCameraId = null;
    fullscreenViewer.hidden = true;
    renderGrid();
  }

  function openFullscreen(camera) {
    closeFullscreen();
    fullscreenCameraId = camera.id;
    document.querySelector('#fullscreen-camera-name').textContent = camera.name;
    fullscreenViewer.hidden = false;
    fullscreenPlayer = createRetryingPlayer(fullscreenStage, camera.high_stream, snapshot.go2rtc_url, fullscreenOffline, {
      timeoutMs: 12000,
      retryMs: 5000
    });
    disposeGridPlayers();
  }

  document.querySelector('#screen-add-camera').addEventListener('click', async () => {
    const select = document.querySelector('#screen-camera-select');
    const cameraId = select.value;
    if (!cameraId || layout.includes(cameraId)) return;
    layout.push(cameraId);
    try {
      await persistLayout();
      renderGrid();
      updateAddOptions();
    } catch (error) {
      layout = layout.filter((id) => id !== cameraId);
      notify(error?.message || String(error), 'error');
    }
  });

  document.querySelector('#exit-camera-fullscreen').addEventListener('click', closeFullscreen);
  fullscreenStage.addEventListener('click', closeFullscreen);
  document.querySelector('#toggle-window-fullscreen').addEventListener('click', async () => {
    try {
      const isFullscreen = await currentWindow.isFullscreen();
      await currentWindow.setFullscreen(!isFullscreen);
    } catch (error) {
      notify(error?.message || String(error), 'error');
    }
  });
  document.querySelector('#close-screen-window').addEventListener('click', () => currentWindow.close());

  window.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !fullscreenViewer.hidden) {
      event.preventDefault();
      closeFullscreen();
    }
  });
  window.addEventListener('resize', updateGridDimensions);
  const resizeObserver = new ResizeObserver(updateGridDimensions);
  resizeObserver.observe(grid);

  updateAddOptions();
  renderGrid();

  // Keep the screen header status current without blocking video rendering.
  window.setInterval(async () => {
    try {
      const latest = await invoke('get_app_snapshot');
      snapshot = latest;
      camerasById.clear();
      latest.cameras.forEach((camera) => camerasById.set(camera.id, camera));
      const storedLayout = (latest.layouts[String(screenIndex)] || []).filter((id) => camerasById.has(id));
      if (JSON.stringify(storedLayout) !== JSON.stringify(layout)) {
        layout = storedLayout;
        if (fullscreenCameraId && !camerasById.has(fullscreenCameraId)) closeFullscreen();
        else renderGrid();
      }
      updateAddOptions();
      const ready = latest.relay_ready;
      const pill = document.querySelector('#screen-relay-state');
      if (!pill) return;
      pill.className = `status-pill ${ready ? 'status-online' : 'status-offline'}`;
      pill.innerHTML = `<span class="status-dot"></span>${ready ? 'Система активна' : 'Нет связи с go2rtc'}`;
    } catch { /* The individual tile watchdogs handle stream errors. */ }
  }, 5000);
}

boot();