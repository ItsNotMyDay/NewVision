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

  snapshot.groups ||= [];
  snapshot.qualities ||= {};

  if (!didRestoreWindows) {
    didRestoreWindows = true;
    if (snapshot.cameras.length > 0 && snapshot.selected_monitors.length > 0) {
      invoke('open_monitor_windows', { monitorIndices: snapshot.selected_monitors }).catch((error) => {
        notify(error?.message || String(error), 'warning');
      });
    }
  }

  const selected = new Set(snapshot.selected_monitors);
  const libraryMarkup = () => {
    const groups = snapshot.groups.map((group) => {
      const cameras = snapshot.cameras.filter((camera) => camera.group_id === group.id);
      return `
        <section class="library-group drop-zone" data-drop-zone data-drop-group="${escapeHtml(group.id)}">
          <header class="library-group-heading">
            <div class="group-title-wrap"><span class="group-icon">▦</span><strong>${escapeHtml(group.name)}</strong><span class="group-count">${cameras.length}</span></div>
            <button class="text-button" type="button" data-rename-group="${escapeHtml(group.id)}" data-group-name="${escapeHtml(group.name)}">Переименовать</button>
          </header>
          <div class="group-camera-list">${cameras.map(cameraRow).join('') || '<div class="group-drop-hint">Перетащите камеры сюда</div>'}</div>
        </section>`;
    }).join('');

    const ungrouped = snapshot.cameras.filter((camera) => !camera.group_id || !snapshot.groups.some((group) => group.id === camera.group_id));
    return `
      ${groups}
      <section class="library-group library-ungrouped drop-zone" data-drop-zone data-drop-group="">
        <header class="library-group-heading">
          <div class="group-title-wrap"><span class="group-icon">⌑</span><strong>Без группы</strong><span class="group-count">${ungrouped.length}</span></div>
        </header>
        <div class="group-camera-list">${ungrouped.map(cameraRow).join('') || '<div class="group-drop-hint">Перетащите камеры сюда</div>'}</div>
      </section>
      ${snapshot.cameras.length === 0 ? `
        <div class="empty-state camera-empty">
          <div class="empty-camera-icon">◎</div>
          <strong>Пока нет камер</strong>
          <span>Добавьте первую камеру Yoosee по IP-адресу в сети Radmin VPN.</span>
          <button class="button button-secondary" id="empty-add-camera" type="button">Добавить камеру</button>
        </div>` : ''}`;
  };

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
            <p>Выберите монитор — затем отметьте камеры и группы для полноэкранной раскладки.</p>
          </div>
          <div class="summary-card">
            <span class="summary-number">${snapshot.cameras.length}</span>
            <span class="summary-label">${snapshot.cameras.length === 1 ? 'камера сохранена' : 'камер сохранено'}</span>
          </div>
        </section>

        <section class="panel monitor-panel">
          <div class="panel-heading">
            <div>
              <div class="eyebrow">ЭКРАНЫ</div>
              <h2>Мониторы</h2>
              <p>Отметьте монитор, чтобы сразу выбрать камеры и открыть видеосетку на весь экран.</p>
            </div>
          </div>
          <div class="monitor-list" id="monitor-list">
            ${monitors.map((monitor) => `
              <label class="monitor-option ${selected.has(monitor.index) ? 'is-selected' : ''}">
                <input type="checkbox" data-monitor-index="${monitor.index}" ${selected.has(monitor.index) ? 'checked' : ''} ${snapshot.cameras.length === 0 ? 'disabled' : ''} />
                <span class="monitor-glyph"><span></span></span>
                <span class="monitor-copy">
                  <strong>${escapeHtml(monitor.name)}</strong>
                  <small>${monitor.width} × ${monitor.height} · ${Math.round(monitor.scale_factor * 100)}%</small>
                </span>
                <span class="monitor-check">${selected.has(monitor.index) ? '● Активен' : 'Открыть'}</span>
              </label>`).join('') || '<div class="empty-state">Мониторы не обнаружены.</div>'}
          </div>
          <div class="panel-footnote">${snapshot.cameras.length === 0 ? 'Сначала добавьте хотя бы одну камеру.' : 'Чтобы закрыть экран, снимите отметку с соответствующего монитора. На экране нет общей панели управления — только видеосетка.'}</div>
        </section>

        <section class="panel cameras-panel">
          <div class="panel-heading camera-heading">
            <div>
              <div class="eyebrow">БИБЛИОТЕКА УСТРОЙСТВ</div>
              <h2>Камеры и группы</h2>
              <p>Перетаскивайте камеры между группами или меняйте их порядок внутри списка.</p>
            </div>
            <div class="library-actions">
              <span class="subtle-counter">${snapshot.cameras.length} камер</span>
              <button class="button button-secondary button-compact" id="create-group-button" type="button">＋ Новая группа</button>
            </div>
          </div>
          <div class="camera-library" id="camera-library">${libraryMarkup()}</div>
        </section>

        <footer class="dashboard-footer">
          <span>NewVision 0.1.3</span>
          <span>Потоки: RTSP → go2rtc → WebRTC / MSE</span>
          <button class="text-button" id="refresh-state" type="button">Обновить статус</button>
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

      <dialog class="camera-dialog screen-chooser-dialog" id="screen-chooser-dialog">
        <form class="dialog-card chooser-card" method="dialog">
          <div class="dialog-heading">
            <div><div class="eyebrow">НОВАЯ РАСКЛАДКА</div><h2 id="chooser-title">Выберите камеры</h2></div>
            <button type="button" class="icon-button" id="close-chooser-dialog" aria-label="Закрыть">×</button>
          </div>
          <p class="chooser-description">Можно отметить отдельные камеры или группу целиком. Выбранные устройства появятся в сетке на этом мониторе.</p>
          <div class="chooser-list" id="chooser-list"></div>
          <div class="dialog-actions">
            <button type="button" class="button button-ghost" id="cancel-chooser">Отмена</button>
            <button type="button" class="button button-primary" id="confirm-chooser" disabled>Открыть видеосетку</button>
          </div>
        </form>
      </dialog>
    </div>`;

  const cameraDialog = document.querySelector('#camera-dialog');
  const chooserDialog = document.querySelector('#screen-chooser-dialog');
  const openCameraDialog = () => cameraDialog.showModal();
  document.querySelector('#open-camera-modal')?.addEventListener('click', openCameraDialog);
  document.querySelector('#empty-add-camera')?.addEventListener('click', openCameraDialog);
  document.querySelector('#close-camera-dialog').addEventListener('click', () => cameraDialog.close());
  document.querySelector('#cancel-camera-dialog').addEventListener('click', () => cameraDialog.close());

  let pendingMonitorInput = null;
  let pendingMonitorIndex = null;
  let chosenCameraIds = new Set();

  function refreshChooserState() {
    document.querySelectorAll('[data-camera-toggle]').forEach((input) => {
      input.checked = chosenCameraIds.has(input.dataset.cameraToggle);
    });
    document.querySelectorAll('[data-group-toggle]').forEach((input) => {
      const groupCameras = snapshot.cameras.filter((camera) => camera.group_id === input.dataset.groupToggle);
      const selectedCount = groupCameras.filter((camera) => chosenCameraIds.has(camera.id)).length;
      input.checked = groupCameras.length > 0 && selectedCount === groupCameras.length;
      input.indeterminate = selectedCount > 0 && selectedCount < groupCameras.length;
    });
    document.querySelector('#confirm-chooser').disabled = chosenCameraIds.size === 0;
    document.querySelector('#confirm-chooser').textContent = chosenCameraIds.size
      ? `Открыть видеосетку · ${chosenCameraIds.size}`
      : 'Открыть видеосетку';
  }

  function openScreenChooser(monitorIndex, input) {
    pendingMonitorInput = input;
    pendingMonitorIndex = monitorIndex;
    chosenCameraIds = new Set((snapshot.layouts[String(monitorIndex)] || []).filter((id) => snapshot.cameras.some((camera) => camera.id === id)));
    document.querySelector('#chooser-title').textContent = `Монитор ${monitorIndex + 1} · камеры`;

    const groupsMarkup = snapshot.groups.map((group) => {
      const cameras = snapshot.cameras.filter((camera) => camera.group_id === group.id);
      return `
        <section class="chooser-group">
          <label class="chooser-row chooser-group-row">
            <input type="checkbox" data-group-toggle="${escapeHtml(group.id)}" ${cameras.length ? '' : 'disabled'} />
            <span class="chooser-check"></span><strong>${escapeHtml(group.name)}</strong><span class="chooser-count">${cameras.length}</span>
          </label>
          <div class="chooser-group-cameras">
            ${cameras.map((camera) => chooserCameraRow(camera)).join('')}
          </div>
        </section>`;
    }).join('');
    const ungrouped = snapshot.cameras.filter((camera) => !camera.group_id || !snapshot.groups.some((group) => group.id === camera.group_id));
    const ungroupedMarkup = ungrouped.length ? `
      <section class="chooser-group">
        <div class="chooser-section-label">БЕЗ ГРУППЫ</div>
        ${ungrouped.map((camera) => chooserCameraRow(camera)).join('')}
      </section>` : '';

    document.querySelector('#chooser-list').innerHTML = groupsMarkup + ungroupedMarkup;
    document.querySelectorAll('[data-camera-toggle]').forEach((input) => {
      input.addEventListener('change', () => {
        const id = input.dataset.cameraToggle;
        if (input.checked) chosenCameraIds.add(id);
        else chosenCameraIds.delete(id);
        refreshChooserState();
      });
    });
    document.querySelectorAll('[data-group-toggle]').forEach((input) => {
      input.addEventListener('change', () => {
        const groupId = input.dataset.groupToggle;
        snapshot.cameras.filter((camera) => camera.group_id === groupId).forEach((camera) => {
          if (input.checked) chosenCameraIds.add(camera.id);
          else chosenCameraIds.delete(camera.id);
        });
        refreshChooserState();
      });
    });

    refreshChooserState();
    chooserDialog.showModal();
  }

  document.querySelectorAll('[data-monitor-index]').forEach((input) => {
    input.addEventListener('change', async () => {
      const monitorIndex = Number(input.dataset.monitorIndex);
      const card = input.closest('.monitor-option');
      if (input.checked) {
        if (!snapshot.cameras.length) {
          input.checked = false;
          return;
        }
        card.classList.add('is-selected');
        openScreenChooser(monitorIndex, input);
      } else {
        try {
          await invoke('close_monitor_window', { monitorIndex });
          selected.delete(monitorIndex);
          card.classList.remove('is-selected');
          card.querySelector('.monitor-check').textContent = 'Открыть';
          notify('Экран закрыт', 'success');
        } catch (error) {
          input.checked = true;
          notify(error?.message || String(error), 'error');
        }
      }
    });
  });

  function cancelScreenChooser() {
    chooserDialog.close();
    if (pendingMonitorInput && !selected.has(pendingMonitorIndex)) {
      pendingMonitorInput.checked = false;
      pendingMonitorInput.closest('.monitor-option')?.classList.remove('is-selected');
    }
    pendingMonitorInput = null;
    pendingMonitorIndex = null;
  }

  document.querySelector('#cancel-chooser').addEventListener('click', cancelScreenChooser);
  document.querySelector('#close-chooser-dialog').addEventListener('click', cancelScreenChooser);

  document.querySelector('#confirm-chooser').addEventListener('click', async () => {
    if (pendingMonitorIndex === null || chosenCameraIds.size === 0) return;
    const button = document.querySelector('#confirm-chooser');
    button.disabled = true;
    button.textContent = 'Открываем…';
    try {
      await invoke('open_monitor_window', {
        monitorIndex: pendingMonitorIndex,
        cameraIds: [...chosenCameraIds]
      });
      selected.add(pendingMonitorIndex);
      pendingMonitorInput?.closest('.monitor-option')?.classList.add('is-selected');
      if (pendingMonitorInput) {
        pendingMonitorInput.checked = true;
        const status = pendingMonitorInput.closest('.monitor-option')?.querySelector('.monitor-check');
        if (status) status.textContent = '● Активен';
      }
      chooserDialog.close();
      notify('Полноэкранная видеосетка открыта', 'success');
    } catch (error) {
      if (pendingMonitorInput && !selected.has(pendingMonitorIndex)) {
        pendingMonitorInput.checked = false;
        pendingMonitorInput.closest('.monitor-option')?.classList.remove('is-selected');
      }
      notify(error?.message || String(error), 'error');
      button.disabled = false;
      refreshChooserState();
    } finally {
      button.textContent = 'Открыть видеосетку';
      pendingMonitorInput = null;
      pendingMonitorIndex = null;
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
      cameraDialog.close();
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

  document.querySelector('#create-group-button').addEventListener('click', async () => {
    const name = window.prompt('Название новой группы камер:');
    if (!name?.trim()) return;
    try {
      await invoke('add_group', { name: name.trim() });
      notify('Группа создана', 'success');
      await renderDashboard();
    } catch (error) {
      notify(error?.message || String(error), 'error');
    }
  });

  document.querySelectorAll('[data-rename-group]').forEach((button) => {
    button.addEventListener('click', async () => {
      const groupId = button.dataset.renameGroup;
      const name = window.prompt('Новое название группы:', button.dataset.groupName);
      if (!name?.trim() || name.trim() === button.dataset.groupName) return;
      try {
        await invoke('rename_group', { groupId, name: name.trim() });
        notify('Название группы изменено', 'success');
        await renderDashboard();
      } catch (error) {
        notify(error?.message || String(error), 'error');
      }
    });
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

  let draggedCameraId = null;
  document.querySelectorAll('[data-camera-id]').forEach((row) => {
    row.addEventListener('dragstart', (event) => {
      draggedCameraId = row.dataset.cameraId;
      row.classList.add('is-dragging');
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('text/plain', draggedCameraId);
    });
    row.addEventListener('dragend', () => {
      draggedCameraId = null;
      row.classList.remove('is-dragging');
      document.querySelectorAll('.drop-zone').forEach((zone) => zone.classList.remove('is-drop-target'));
    });
  });

  document.querySelectorAll('[data-drop-zone]').forEach((zone) => {
    zone.addEventListener('dragover', (event) => {
      if (!draggedCameraId) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'move';
      zone.classList.add('is-drop-target');
    });
    zone.addEventListener('dragleave', (event) => {
      if (!zone.contains(event.relatedTarget)) zone.classList.remove('is-drop-target');
    });
    zone.addEventListener('drop', async (event) => {
      event.preventDefault();
      zone.classList.remove('is-drop-target');
      const cameraId = draggedCameraId || event.dataTransfer.getData('text/plain');
      if (!cameraId) return;
      const rows = [...zone.querySelectorAll('[data-camera-id]')].filter((row) => row.dataset.cameraId !== cameraId);
      const targetRow = event.target.closest('[data-camera-id]');
      let targetIndex = rows.length;
      if (targetRow && rows.includes(targetRow)) {
        const bounds = targetRow.getBoundingClientRect();
        targetIndex = rows.indexOf(targetRow) + (event.clientY > bounds.top + bounds.height / 2 ? 1 : 0);
      }
      try {
        await invoke('move_camera', {
          cameraId,
          targetGroupId: zone.dataset.dropGroup || null,
          targetIndex
        });
        await renderDashboard();
      } catch (error) {
        notify(error?.message || String(error), 'error');
      }
    });
  });

  window.setInterval(async () => {
    try {
      const latest = await invoke('get_app_snapshot');
      selected.clear();
      latest.selected_monitors.forEach((index) => selected.add(index));
      document.querySelectorAll('[data-monitor-index]').forEach((input) => {
        const active = selected.has(Number(input.dataset.monitorIndex));
        input.checked = active;
        const card = input.closest('.monitor-option');
        card?.classList.toggle('is-selected', active);
        const status = card?.querySelector('.monitor-check');
        if (status) status.textContent = active ? '● Активен' : 'Открыть';
      });
    } catch { /* The manager remains usable while a screen is being closed. */ }
  }, 2500);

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
    <article class="camera-row" draggable="true" data-camera-id="${escapeHtml(camera.id)}">
      <span class="camera-drag-handle" title="Перетащить">⠿</span>
      <div class="camera-device-icon">◎</div>
      <div class="camera-main-copy">
        <strong>${escapeHtml(camera.name)}</strong>
        <span>${escapeHtml(camera.ip)}:${camera.port}</span>
      </div>
      <div class="camera-stream-tags"><span>SUB</span><span>HD</span></div>
      <button class="icon-button danger-icon" data-delete-camera="${escapeHtml(camera.id)}" data-camera-name="${escapeHtml(camera.name)}" title="Удалить камеру" aria-label="Удалить камеру" type="button">×</button>
    </article>`;
}

function chooserCameraRow(camera) {
  return `
    <label class="chooser-row chooser-camera-row">
      <input type="checkbox" data-camera-toggle="${escapeHtml(camera.id)}" />
      <span class="chooser-check"></span>
      <span class="chooser-camera-copy"><strong>${escapeHtml(camera.name)}</strong><small>${escapeHtml(camera.ip)}:${camera.port}</small></span>
    </label>`;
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
  snapshot.qualities ||= {};
  const camerasById = new Map(snapshot.cameras.map((camera) => [camera.id, camera]));
  let layout = [...(snapshot.layouts[String(screenIndex)] || [])].filter((id) => camerasById.has(id));
  let qualities = { ...(snapshot.qualities[String(screenIndex)] || {}) };
  let gridPlayers = [];

  appRoot.innerHTML = `
    <main class="screen-wall">
      <section class="adaptive-grid" id="adaptive-grid"></section>
      <div class="grid-empty" id="grid-empty" ${layout.length ? 'hidden' : ''}>
        <div class="empty-camera-icon">◎</div>
        <strong>Нет камер в этой раскладке</strong>
        <span>Выберите камеры или группу в управляющем окне NewVision.</span>
      </div>
    </main>`;

  const grid = document.querySelector('#adaptive-grid');
  const emptyState = document.querySelector('#grid-empty');

  async function persistLayout() {
    await invoke('save_screen_layout', { screenIndex, cameraIds: layout });
  }

  function disposeGridPlayers() {
    for (const player of gridPlayers) player.dispose();
    gridPlayers = [];
  }

  function bestGridShape(count, width, height) {
    if (!count) return { columns: 1, rows: 1 };
    let best = null;
    for (let columns = 1; columns <= count; columns++) {
      const rows = Math.ceil(count / columns);
      const cellWidth = width / columns;
      const cellHeight = height / rows;
      const fitWidth = Math.min(cellWidth, cellHeight * (16 / 9));
      const tileArea = fitWidth * fitWidth * 9 / 16;
      const unused = columns * rows - count;
      const score = tileArea * count - unused * tileArea * 0.035;
      if (!best || score > best.score) best = { columns, rows, score };
    }
    return best;
  }

  function updateGridDimensions() {
    const count = layout.length;
    if (!count) return;
    const bounds = grid.getBoundingClientRect();
    const shape = bestGridShape(count, bounds.width, bounds.height);
    grid.style.gridTemplateColumns = `repeat(${shape.columns}, minmax(0, 1fr))`;
    grid.style.gridTemplateRows = `repeat(${shape.rows}, minmax(0, 1fr))`;
  }

  function createTile(camera) {
    const tile = document.createElement('article');
    tile.className = 'camera-tile';
    let selectedQuality = qualities[camera.id] === 'high' ? 'high' : 'low';
    tile.innerHTML = `
      <div class="video-host"></div>
      <div class="offline-layer" hidden><strong class="offline-title">Камера не в сети</strong><span class="offline-countdown">Повторное подключение через 5 с</span></div>
      <div class="screen-tile-overlay">
        <span class="screen-tile-name">${escapeHtml(camera.name)}</span>
        <label class="tile-quality-control" title="Выбрать видеопоток">
          <span>Качество</span>
          <select class="tile-quality-select" aria-label="Качество камеры ${escapeHtml(camera.name)}">
            <option value="low" ${selectedQuality === 'low' ? 'selected' : ''}>SUB</option>
            <option value="high" ${selectedQuality === 'high' ? 'selected' : ''}>HD</option>
          </select>
        </label>
        <button class="tile-remove" type="button" title="Убрать камеру с этого экрана" aria-label="Убрать камеру">×</button>
      </div>`;

    const host = tile.querySelector('.video-host');
    const offline = tile.querySelector('.offline-layer');
    let player = null;

    const mountPlayer = () => {
      player?.dispose();
      const stream = selectedQuality === 'high' ? camera.high_stream : camera.low_stream;
      player = createRetryingPlayer(host, stream, snapshot.go2rtc_url, offline);
    };
    mountPlayer();
    gridPlayers.push({
      dispose() {
        player?.dispose();
        player = null;
      }
    });

    tile.querySelector('.tile-quality-select').addEventListener('change', async (event) => {
      const nextQuality = event.currentTarget.value === 'high' ? 'high' : 'low';
      const previousQuality = selectedQuality;
      selectedQuality = nextQuality;
      try {
        await invoke('save_screen_quality', { screenIndex, cameraId: camera.id, quality: selectedQuality });
        qualities[camera.id] = selectedQuality;
        mountPlayer();
      } catch (error) {
        selectedQuality = previousQuality;
        event.currentTarget.value = previousQuality;
        notify(error?.message || String(error), 'error');
      }
    });

    tile.querySelector('.tile-remove').addEventListener('click', async () => {
      const previousLayout = [...layout];
      layout = layout.filter((id) => id !== camera.id);
      try {
        await persistLayout();
        renderGrid();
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
      grid.style.gridTemplateRows = '';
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

  window.addEventListener('resize', updateGridDimensions);
  const resizeObserver = new ResizeObserver(updateGridDimensions);
  resizeObserver.observe(grid);
  renderGrid();

  // Escape closes this dedicated fullscreen screen; there is no in-window toolbar.
  window.addEventListener('keydown', async (event) => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    try {
      await invoke('close_monitor_window', { monitorIndex: screenIndex });
    } catch {
      currentWindow.close();
    }
  });

  // Sync layout changes from the management window while keeping this screen UI-free.
  window.setInterval(async () => {
    try {
      const latest = await invoke('get_app_snapshot');
      snapshot = latest;
      camerasById.clear();
      latest.cameras.forEach((camera) => camerasById.set(camera.id, camera));
      const storedLayout = (latest.layouts[String(screenIndex)] || []).filter((id) => camerasById.has(id));
      const latestQualities = latest.qualities?.[String(screenIndex)] || {};
      const layoutChanged = JSON.stringify(storedLayout) !== JSON.stringify(layout);
      const qualityChanged = JSON.stringify(latestQualities) !== JSON.stringify(qualities);
      if (layoutChanged || qualityChanged) {
        layout = storedLayout;
        qualities = { ...latestQualities };
        renderGrid();
      }
    } catch { /* Retry on the next snapshot poll. */ }
  }, 3000);
}

boot();
