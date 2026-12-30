'use strict';

(() => {
  const MONTHS_ID = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];
  const DAYS_SHORT = ['Min', 'Sen', 'Sel', 'Rab', 'Kam', 'Jum', 'Sab'];
  const DAYS_FULL = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];
  const STATUS_LABELS = {
    draft: 'Draft',
    scheduled: 'Terjadwal',
    publishing: 'Diproses',
    published: 'Terbit',
    failed: 'Gagal',
  };

  const COMPOSER_DRAFT_KEY = 'sosmedhub_composer_draft_v1';

  function readComposerDraft() {
    try {
      const draft = JSON.parse(sessionStorage.getItem(COMPOSER_DRAFT_KEY) || 'null');
      return draft && typeof draft === 'object' ? draft : null;
    } catch {
      return null;
    }
  }

  function persistComposerDraft() {
    const modal = document.getElementById('composer-modal');
    if (!modal || modal.hidden || state.composer.editingPostId) return;
    const draft = {
      title: document.getElementById('composer-title')?.value || '',
      pillar: document.getElementById('composer-pillar')?.value || 'Umum',
      caption: getGlobalCaption(),
      firstComment: document.getElementById('composer-first-comment')?.value || '',
      scheduledLocal: document.getElementById('composer-schedule-dt')?.value || '',
      aiPrompt: document.getElementById('composer-ai-prompt')?.value || '',
      aiTone: document.getElementById('composer-ai-tone')?.value || 'personal',
      selectedChannelIds: [...state.composer.selectedChannelIds],
      overrides: state.composer.overrides,
      media: state.composer.media,
    };
    try {
      sessionStorage.setItem(COMPOSER_DRAFT_KEY, JSON.stringify(draft));
    } catch {
      // Draft persistence is best-effort when browser storage is unavailable.
    }
  }

  function clearComposerDraft() {
    sessionStorage.removeItem(COMPOSER_DRAFT_KEY);
  }

  const state = {
    view: 'calendar',
    tzLabel: 'WIB',
    tzOffsetMinutes: 420,
    livePublishEnabled: false,
    runtime: null,
    platforms: [],
    channels: [],
    posts: [],
    media: [],
    analytics: null,
    logs: [],
    nowLocal: null,
    // Calendar controls
    calMode: 'month', // 'month' | 'week'
    calAnchorDate: null, // { year, month, day }
    platformFilter: 'all',
    queueSearch: '',
    queueChannelFilter: 'all',
    // Composer state
    composer: {
      editingPostId: null,
      selectedChannelIds: [],
      overrides: {}, // channelId -> { caption, title, firstComment }
      activeOverrideTab: 'global', // 'global' | channelId
      activePreviewChannelId: null,
      media: [], // hydrated media objs
      existingTargets: [], // for edit mode
    },
  };

  function esc(val) {
    return String(val ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function safeUrl(url) {
    if (!url || typeof url !== 'string') return '';
    if (url.startsWith('/api/') || url.startsWith('/')) return url;
    return '';
  }

  function formatBytes(n) {
    if (!n) return '0 B';
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    return `${(n / (1024 * 1024)).toFixed(2)} MB`;
  }

  function countHashtags(text) {
    const m = String(text || '').match(/(?:^|\s)#[a-zA-Z0-9_\u00C0-\u024F]+/g);
    return m ? m.length : 0;
  }

  function getPlatformSpec(id) {
    return state.platforms.find((p) => p.id === id) || {
      id,
      label: id,
      shortLabel: String(id || '??').slice(0, 2).toUpperCase(),
      color: '#444444',
      captionLimit: 2200,
      hashtagLimit: 15,
      titleLimit: 0,
      requiresMedia: false,
      supportsFirstComment: true,
    };
  }

  let lastModalTrigger = null;

  function showModal(modal) {
    lastModalTrigger = document.activeElement;
    modal.hidden = false;
  }

  function hideModal(modal) {
    modal.hidden = true;
    if (lastModalTrigger && document.contains(lastModalTrigger)) lastModalTrigger.focus();
    lastModalTrigger = null;
  }

  function toast(message, type = 'info') {
    const region = document.getElementById('toast-region');
    const el = document.createElement('div');
    el.className = `toast ${type}`;
    el.textContent = message;
    region.appendChild(el);
    setTimeout(() => {
      el.remove();
    }, 3600);
  }

  async function api(path, opts = {}) {
    const init = {
      method: opts.method || 'GET',
      headers: { ...(opts.headers || {}) },
    };
    if (opts.json !== undefined) {
      init.headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(opts.json);
    } else if (opts.body !== undefined) {
      init.body = opts.body;
    }
    const res = await fetch(path, init);
    if (res.status === 401) window.location.replace('/login');
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const details = Array.isArray(data.details) ? ` ${data.details.join(' ')}` : '';
      const err = new Error((data.error || `HTTP ${res.status}`) + details);
      err.status = res.status;
      err.details = data.details;
      throw err;
    }
    return data;
  }

  function pad2(n) {
    return String(n).padStart(2, '0');
  }

  function makeDateKey(y, m, d) {
    const dt = new Date(Date.UTC(y, m - 1, d));
    return {
      year: dt.getUTCFullYear(),
      month: dt.getUTCMonth() + 1,
      day: dt.getUTCDate(),
      dow: dt.getUTCDay(),
      key: `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())}`,
    };
  }

  function initTheme() {
    const saved = localStorage.getItem('sosmedhub_theme') || 'light';
    document.documentElement.setAttribute('data-theme', saved);
    updateThemeIcon();
  }

  function updateThemeIcon() {
    const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
    const el = document.getElementById('icon-theme');
    if (el) el.innerHTML = isDark ? window.ICONS.sun : window.ICONS.moon;
  }

  function hydrateIcons() {
    const plus = document.getElementById('icon-plus');
    if (plus) plus.innerHTML = window.ICONS.plus;
    document.querySelectorAll('[data-icon]').forEach((el) => {
      const k = el.getAttribute('data-icon');
      if (window.ICONS[k]) el.innerHTML = window.ICONS[k];
    });
  }

  async function refreshAll() {
    const [boot, postsRes, mediaRes, logsRes] = await Promise.all([
      api('/api/bootstrap'),
      api('/api/posts'),
      api('/api/media'),
      api('/api/logs?limit=60'),
    ]);
    state.tzLabel = boot.tzLabel;
    state.tzOffsetMinutes = boot.tzOffsetMinutes;
    state.livePublishEnabled = boot.livePublishEnabled;
    state.meta = boot.meta;
    state.runtime = boot.runtime || null;
    document.getElementById('composer-ai-help').textContent = boot.aiSetupHint || 'Tulis topik atau brief. Hasil masuk ke Composer dan tetap bisa diedit.';
    document.getElementById('composer-ai').disabled = Boolean(boot.aiSetupHint);
    state.platforms = boot.platforms;
    state.channels = boot.channels;
    state.analytics = boot.analytics;
    state.nowLocal = boot.nowLocal;
    state.posts = postsRes.posts;
    state.media = mediaRes.media;
    state.logs = logsRes.logs;

    if (!state.calAnchorDate && boot.nowLocal) {
      state.calAnchorDate = { year: boot.nowLocal.year, month: boot.nowLocal.month, day: boot.nowLocal.day };
    }

    renderChrome();
    renderCurrentView();
  }

  function renderChrome() {
    document.getElementById('tz-badge').textContent = `${state.tzLabel} (UTC+${state.tzOffsetMinutes / 60})`;
    document.getElementById('composer-tz-inline').textContent = state.tzLabel;

    const modeEl = document.getElementById('mode-indicator');
    const modeLabel = document.getElementById('mode-label');
    if (state.livePublishEnabled) {
      modeEl.classList.add('live');
      modeLabel.textContent = state.channels.some(c=>c.active && c.effectiveMode==='live') ? 'Live aktif' : 'Belum ada akun live';
    } else {
      modeEl.classList.remove('live');
      modeLabel.textContent = 'Simulasi Aman';
    }

    const pubNowBtn = document.getElementById('btn-publish-now');
    if (pubNowBtn) {
      pubNowBtn.textContent = state.livePublishEnabled ? 'Terbitkan Sekarang' : 'Terbitkan (Dry-Run)';
    }

    const queuedCount = state.posts.reduce(
      (acc, p) => acc + p.targets.filter((t) => t.status === 'scheduled' || t.status === 'draft').length,
      0
    );
    document.getElementById('nav-count-queue').textContent = String(queuedCount);
    document.getElementById('nav-count-media').textContent = String(state.media.length);


    // Sidebar channels
    const sideList = document.getElementById('sidebar-channel-list');
    sideList.innerHTML = state.channels
      .map(
        (c) => `
      <button type="button" class="channel-mini-item" data-edit-channel="${esc(c.id)}" title="${esc(c.name)} (${esc(c.effectiveReason)})">
        <span class="plat-badge plat-badge-sm" style="${window.platformDotStyle(c.color)}">${esc(c.shortLabel)}</span>
        <span class="channel-mini-text">
          <span class="channel-mini-name">${esc(c.name)}</span>
          <span class="mini-handle">${esc(c.handle || c.platformLabel)}</span>
        </span>
      </button>
    `
      )
      .join('');
    sideList.querySelectorAll('[data-edit-channel]').forEach((btn) => {
      btn.addEventListener('click', () => openChannelModal(btn.getAttribute('data-edit-channel')));
    });

    const viewMeta = {
      calendar: ['Kalender Konten', `Jadwal lintas platform dalam zona waktu ${state.tzLabel} · seret kartu untuk pindah tanggal`],
      queue: ['Antrean & Draft', 'Kelola status postingan dari draft, terjadwal, gagal, hingga terbit'],
      media: ['Pustaka Media', 'Simpan foto dan video terverifikasi (PNG, JPG, WebP, GIF, MP4, MOV · maks 50 MB)'],
      channels: ['Akun & Integrasi', 'Atur channel, slot jadwal mingguan, dan referensi token environment variable'],
      analytics: ['Aktivitas & Metrik', 'Ringkasan aktual dari database lokal dan log audit publikasi'],
    };
    const [title, sub] = viewMeta[state.view] || viewMeta.calendar;
    document.getElementById('page-title').textContent = title;
    document.getElementById('page-subtitle').textContent = sub;
  }

  function switchView(nextView) {
    state.view = nextView;
    document.querySelectorAll('#main-nav .nav-item').forEach((btn) => {
      const active = btn.getAttribute('data-view') === nextView;
      btn.classList.toggle('active', active);
      if (active) btn.setAttribute('aria-current', 'page');
      else btn.removeAttribute('aria-current');
    });
    document.querySelectorAll('main .view').forEach((sec) => {
      const show = sec.id === `view-${nextView}`;
      sec.hidden = !show;
      sec.classList.toggle('active', show);
    });
    renderChrome();
    renderCurrentView();
  }

  function renderCurrentView() {
    if (state.view === 'calendar') renderCalendar();
    else if (state.view === 'queue') renderQueue();
    else if (state.view === 'media') renderMedia();
    else if (state.view === 'channels') renderChannels();
    else if (state.view === 'analytics') renderAnalytics();
  }

  function collectCalendarEvents() {
    const events = [];
    for (const p of state.posts) {
      for (const t of p.targets) {
        if (!t.scheduledLocal) continue;
        if (state.platformFilter !== 'all' && t.platform !== state.platformFilter) continue;
        events.push({ post: p, target: t, dateKey: t.scheduledLocal.dateKey, timeKey: t.scheduledLocal.timeKey });
      }
    }
    events.sort((a, b) => a.timeKey.localeCompare(b.timeKey));
    return events;
  }

  function renderCalendar() {
    const root = document.getElementById('view-calendar');
    const anchor = state.calAnchorDate || { year: 2026, month: 12, day: 28 };
    const todayKey = state.nowLocal?.dateKey || '';
    const events = collectCalendarEvents();
    const eventsByDate = new Map();
    for (const ev of events) {
      if (!eventsByDate.has(ev.dateKey)) eventsByDate.set(ev.dateKey, []);
      eventsByDate.get(ev.dateKey).push(ev);
    }

    let cells = [];
    let periodLabel = '';
    if (state.calMode === 'month') {
      periodLabel = `${MONTHS_ID[anchor.month - 1]} ${anchor.year}`;
      const firstDow = makeDateKey(anchor.year, anchor.month, 1).dow;
      const startOffset = (firstDow + 6) % 7; // Monday first
      const daysInMonth = new Date(Date.UTC(anchor.year, anchor.month, 0)).getUTCDate();
      const totalCells = Math.ceil((startOffset + daysInMonth) / 7) * 7;
      for (let i = 0; i < totalCells; i++) {
        const info = makeDateKey(anchor.year, anchor.month, 1 - startOffset + i);
        cells.push({ ...info, inMonth: info.month === anchor.month });
      }
    } else {
      const anchorDow = makeDateKey(anchor.year, anchor.month, anchor.day).dow;
      const mondayOffset = (anchorDow + 6) % 7;
      const startDay = anchor.day - mondayOffset;
      const first = makeDateKey(anchor.year, anchor.month, startDay);
      const last = makeDateKey(anchor.year, anchor.month, startDay + 6);
      periodLabel = `${first.day} ${MONTHS_ID[first.month - 1].slice(0, 3)} – ${last.day} ${MONTHS_ID[last.month - 1].slice(0, 3)} ${last.year}`;
      for (let i = 0; i < 7; i++) {
        const info = makeDateKey(anchor.year, anchor.month, startDay + i);
        cells.push({ ...info, inMonth: true });
      }
    }

    const totalScheduled = state.posts.reduce((n, p) => n + p.targets.length, 0);
    const emptyHint =
      totalScheduled === 0
        ? `<div class="cal-empty-hint">
            <div>
              <strong>Kalender masih kosong — belum ada jadwal tersimpan.</strong>
              <span>Buat postingan pertama atau impor folder Siap Upload untuk mulai menjadwalkan konten.</span>
            </div>
            <div class="inline-actions">
              <button type="button" class="btn btn-primary btn-sm" id="btn-empty-create">Buat Postingan</button>
            </div>
          </div>`
        : '';

    const usedPlatforms = [...new Set(state.channels.map((c) => c.platform))];
    const chipsHtml = [
      `<button type="button" class="filter-chip ${state.platformFilter === 'all' ? 'active' : ''}" data-pfilter="all">Semua</button>`,
      ...usedPlatforms.map((pid) => {
        const sp = getPlatformSpec(pid);
        return `<button type="button" class="filter-chip ${state.platformFilter === pid ? 'active' : ''}" data-pfilter="${esc(pid)}">
          <span class="plat-badge plat-badge-sm" style="${window.platformDotStyle(sp.color)}">${esc(sp.shortLabel)}</span>
          ${esc(sp.label)}
        </button>`;
      }),
    ].join('');

    const dowHeaders = ['Sen', 'Sel', 'Rab', 'Kam', 'Jum', 'Sab', 'Min']
      .map((d) => `<div class="cal-dow">${d}</div>`)
      .join('');

    const gridCellsHtml = cells
      .map((c) => {
        const dayEvents = eventsByDate.get(c.key) || [];
        const evHtml = dayEvents
          .map(({ post, target, timeKey }) => {
            const label = post.title || target.effectiveCaption || '(Tanpa judul)';
            return `<div class="cal-event-wrap">
              <button type="button" draggable="${target.status !== 'published' ? 'true' : 'false'}"
                class="cal-event ${esc(target.status)}"
                style="--ev-color:${esc(target.color)}"
                data-post-id="${esc(post.id)}"
                data-target-id="${esc(target.id)}"
                title="${esc(target.channelName)} · ${esc(timeKey)} ${esc(state.tzLabel)} (${esc(deliveryLabel(target))})">
                <span class="cal-event-top">
                  <span class="plat-badge plat-badge-sm" style="${window.platformDotStyle(target.color)}">${esc(target.shortLabel)}</span>
                  <span>${esc(timeKey)}</span>
                </span>
                <span class="cal-event-title">${esc(label)}</span>
              </button>
              ${target.status !== 'published' && target.status !== 'publishing'
                ? `<button type="button" class="cal-reschedule-btn" data-reschedule-target="${esc(target.id)}" aria-label="Pindah jadwal ${esc(label)}">Pindah</button>`
                : ''}
            </div>`;
          })
          .join('');
        return `<div class="cal-cell ${c.inMonth ? '' : 'muted'} ${c.key === todayKey ? 'today' : ''}" data-drop-date="${esc(c.key)}">
          <div class="cal-cell-head">
            <span class="cal-day-num">${c.day}</span>
            <button type="button" class="cal-add-btn" data-quick-date="${esc(c.key)}" title="Buat jadwal pada ${esc(c.key)}" aria-label="Buat jadwal pada ${esc(c.key)}">+</button>
          </div>
          <div class="cal-events">${evHtml}</div>
        </div>`;
      })
      .join('');

    root.innerHTML = `
      <div class="toolbar-card">
        <div class="toolbar-group">
          <button type="button" class="btn btn-quiet btn-sm" id="cal-prev" aria-label="Periode sebelumnya">${window.ICONS.chevLeft}</button>
          <span class="cal-period-label">${esc(periodLabel)}</span>
          <button type="button" class="btn btn-quiet btn-sm" id="cal-next" aria-label="Periode berikutnya">${window.ICONS.chevRight}</button>
          <button type="button" class="btn btn-quiet btn-sm" id="cal-today">Hari Ini</button>
        </div>
        <div class="toolbar-group">
          <div class="segmented" role="group" aria-label="Mode tampilan kalender">
            <button type="button" class="${state.calMode === 'month' ? 'active' : ''}" data-calmode="month">Bulan</button>
            <button type="button" class="${state.calMode === 'week' ? 'active' : ''}" data-calmode="week">Minggu</button>
          </div>
        </div>
      </div>

      <div class="chip-strip">${chipsHtml}</div>
      ${emptyHint}

      <div class="calendar-wrap">
        <div class="cal-header-row">${dowHeaders}</div>
        <div class="cal-grid ${state.calMode === 'week' ? 'week-mode' : ''}">${gridCellsHtml}</div>
      </div>
    `;

    root.querySelector('#cal-prev').addEventListener('click', () => shiftCalendar(-1));
    root.querySelector('#cal-next').addEventListener('click', () => shiftCalendar(1));
    root.querySelector('#cal-today').addEventListener('click', () => {
      if (state.nowLocal) {
        state.calAnchorDate = { year: state.nowLocal.year, month: state.nowLocal.month, day: state.nowLocal.day };
        renderCalendar();
      }
    });
    root.querySelectorAll('[data-calmode]').forEach((b) =>
      b.addEventListener('click', () => {
        state.calMode = b.getAttribute('data-calmode');
        renderCalendar();
      })
    );
    root.querySelectorAll('[data-pfilter]').forEach((b) =>
      b.addEventListener('click', () => {
        state.platformFilter = b.getAttribute('data-pfilter');
        renderCalendar();
      })
    );
    root.querySelector('#btn-empty-create')?.addEventListener('click', () => openComposer());
    root.querySelectorAll('[data-quick-date]').forEach((btn) =>
      btn.addEventListener('click', () => openComposer({ presetDate: btn.getAttribute('data-quick-date') }))
    );

    // Click & drag-drop handlers
    root.querySelectorAll('.cal-event').forEach((evEl) => {
      evEl.addEventListener('click', () => openComposer({ postId: evEl.getAttribute('data-post-id') }));
      evEl.addEventListener('dragstart', (e) => {
        e.dataTransfer.setData('text/plain', evEl.getAttribute('data-target-id'));
        e.dataTransfer.effectAllowed = 'move';
      });
    });
    root.querySelectorAll('[data-reschedule-target]').forEach((button) => {
      button.addEventListener('click', () => openRescheduleModal(button.getAttribute('data-reschedule-target')));
    });

    root.querySelectorAll('[data-drop-date]').forEach((cell) => {
      cell.addEventListener('dragover', (e) => {
        e.preventDefault();
        cell.classList.add('drag-over');
      });
      cell.addEventListener('dragleave', () => cell.classList.remove('drag-over'));
      cell.addEventListener('drop', async (e) => {
        e.preventDefault();
        cell.classList.remove('drag-over');
        const targetId = e.dataTransfer.getData('text/plain');
        const dateKey = cell.getAttribute('data-drop-date');
        if (!targetId || !dateKey) return;
        try {
          await api(`/api/targets/${encodeURIComponent(targetId)}/reschedule`, {
            method: 'PUT',
            json: { dateKey },
          });
          toast(`Jadwal dipindahkan ke ${dateKey} (${state.tzLabel}).`, 'success');
          await refreshAll();
        } catch (err) {
          toast(err.message, 'error');
        }
      });
    });
  }

  function openRescheduleModal(targetId) {
    let found = null;
    for (const post of state.posts) {
      const target = post.targets.find((item) => item.id === targetId);
      if (target) {
        found = { post, target };
        break;
      }
    }
    if (!found) return;
    const modal = document.getElementById('reschedule-modal');
    const input = document.getElementById('reschedule-datetime');
    const error = document.getElementById('reschedule-error');
    const submit = document.getElementById('btn-submit-reschedule');
    const current = found.target.scheduledLocal?.isoLocal || '';
    document.getElementById('reschedule-description').textContent = `${found.post.title || '(Tanpa judul)'} · ${found.target.channelName}`;
    input.value = current;
    error.hidden = true;
    error.textContent = '';
    modal.dataset.targetId = targetId;
    submit.disabled = false;
    showModal(modal);
    input.focus();
  }

  async function submitReschedule(event) {
    event.preventDefault();
    const modal = document.getElementById('reschedule-modal');
    const input = document.getElementById('reschedule-datetime');
    const error = document.getElementById('reschedule-error');
    const submit = document.getElementById('btn-submit-reschedule');
    const targetId = modal.dataset.targetId;
    if (!targetId || !input.value) return;
    submit.disabled = true;
    error.hidden = true;
    try {
      const result = await api(`/api/targets/${encodeURIComponent(targetId)}/reschedule`, {
        method: 'PUT',
        json: { scheduledLocal: input.value },
      });
      hideModal(modal);
      toast(`Jadwal dipindahkan ke ${result.scheduledLocal.dateKey} ${result.scheduledLocal.timeKey} (${state.tzLabel}).`, 'success');
      await refreshAll();
    } catch (err) {
      error.hidden = false;
      error.textContent = err.message || 'Jadwal gagal dipindahkan.';
      submit.disabled = false;
    }
  }

  function shiftCalendar(dir) {
    const a = state.calAnchorDate;
    if (state.calMode === 'month') {
      const next = makeDateKey(a.year, a.month + dir, 1);
      state.calAnchorDate = { year: next.year, month: next.month, day: 1 };
    } else {
      const next = makeDateKey(a.year, a.month, a.day + dir * 7);
      state.calAnchorDate = { year: next.year, month: next.month, day: next.day };
    }
    renderCalendar();
  }

  function renderQueue() {
    const root = document.getElementById('view-queue');
    const q = state.queueSearch.trim().toLowerCase();
    const chFilter = state.queueChannelFilter;

    const buckets = { draft: [], scheduled: [], failed: [], published: [] };
    for (const post of state.posts) {
      for (const target of post.targets) {
        if (chFilter !== 'all' && target.channelId !== chFilter) continue;
        if (q) {
          const hay = `${post.title} ${target.effectiveCaption} ${post.pillar} ${target.channelName}`.toLowerCase();
          if (!hay.includes(q)) continue;
        }
        const key = target.status === 'publishing' ? 'scheduled' : target.status;
        if (buckets[key]) buckets[key].push({ post, target });
      }
    }
    buckets.scheduled.sort((a, b) => String(a.target.scheduledAt || '').localeCompare(String(b.target.scheduledAt || '')));
    buckets.published.sort((a, b) => String(b.target.publishedAt || '').localeCompare(String(a.target.publishedAt || '')));

    const cols = [
      { key: 'draft', label: 'Draft', cls: 'status-draft' },
      { key: 'scheduled', label: 'Terjadwal', cls: 'status-scheduled' },
      { key: 'failed', label: 'Gagal', cls: 'status-failed' },
      { key: 'published', label: 'Selesai', cls: 'status-published' },
    ];

    const chOpts = [
      `<option value="all" ${chFilter === 'all' ? 'selected' : ''}>Semua channel</option>`,
      ...state.channels.map(
        (c) => `<option value="${esc(c.id)}" ${chFilter === c.id ? 'selected' : ''}>${esc(c.name)}</option>`
      ),
    ].join('');

    const boardHtml = cols
      .map((col) => {
        const items = buckets[col.key];
        const cardsHtml = items.length
          ? items
              .map(({ post, target }) => {
                const thumb = post.media[0];
                const thumbHtml =
                  thumb && thumb.media_kind === 'image'
                    ? `<img class="post-card-thumb" src="${esc(safeUrl(thumb.url))}" alt="${esc(thumb.original_name)}" loading="lazy" />`
                    : '';
                const schedText = target.scheduledLocal
                  ? `${target.scheduledLocal.dateKey} · ${target.scheduledLocal.timeKey} ${state.tzLabel}`
                  : 'Belum dijadwalkan';
                const errHtml = target.lastError
                  ? `<div class="validation-panel has-err">${esc(target.lastError)}</div>`
                  : '';
                const modeTag = target.status === 'published' ? ` · ${target.publishMode.toUpperCase()}` : '';
                return `<article class="post-card">
                  <div class="post-card-head">
                    <span class="inline-actions inline-actions-tight">
                      <span class="plat-badge plat-badge-sm" style="${window.platformDotStyle(target.color)}">${esc(target.shortLabel)}</span>
                      <strong class="channel-card-channel-name">${esc(target.channelName)}</strong>
                    </span>
                    <span class="status-pill ${col.cls}">${esc(deliveryLabel(target))}</span>
                  </div>
                  ${thumbHtml}
                  ${post.title ? `<h4 class="post-card-title">${esc(post.title)}</h4>` : ''}
                  <p class="post-card-snippet">${esc(target.effectiveCaption || '(Media saja)')}</p>
                  <div class="post-card-meta">${esc(schedText)}${esc(modeTag)}</div>
                  ${errHtml}
                  <div class="post-card-actions">
                    <button type="button" class="btn btn-quiet btn-sm" data-edit-post="${esc(post.id)}">Edit</button>
                    ${
                      target.status === 'draft'
                        ? `<button type="button" class="btn btn-quiet btn-sm" data-next-slot="${esc(target.id)}">Slot Berikutnya</button>`
                        : ''
                    }
                    ${
                      target.status === 'failed'
                        ? `<button type="button" class="btn btn-primary btn-sm" data-retry-target="${esc(target.id)}">Coba Ulang</button>`
                        : ''
                    }
                    ${
                      target.status !== 'published'
                        ? `<button type="button" class="btn btn-quiet btn-sm" data-pub-now="${esc(target.id)}">${state.livePublishEnabled ? 'Terbitkan' : 'Dry-Run'}</button>`
                        : `<button type="button" class="btn btn-quiet btn-sm" data-metrics-target="${esc(target.id)}">Catat Metrik</button>`
                    }
                    <button type="button" class="btn btn-danger-quiet btn-sm" data-del-target="${esc(target.id)}">Hapus</button>
                  </div>
                </article>`;
              })
              .join('')
          : `<p class="empty-inline">Tidak ada item.</p>`;
        return `<div class="kanban-col">
          <div class="kanban-col-head">
            <span>${col.label}</span>
            <span class="nav-count">${items.length}</span>
          </div>
          ${cardsHtml}
        </div>`;
      })
      .join('');

    // Search input keeps focus cleanly across re-renders
    const prevSearch = document.getElementById('queue-search');
    const hadFocus = document.activeElement === prevSearch;
    const caret = hadFocus ? prevSearch.selectionStart : null;

    root.innerHTML = `
      <div class="toolbar-card">
        <div class="toolbar-group queue-toolbar-group">
          <input type="search" id="queue-search" class="input queue-search-input" placeholder="Cari judul, caption, pilar..." value="${esc(state.queueSearch)}" />
          <select id="queue-channel-filter" class="input queue-channel-filter">${chOpts}</select>
        </div>
        <button type="button" class="btn btn-primary btn-sm" id="queue-new-btn">+ Buat Postingan</button>
      </div>
      <div class="kanban-grid">${boardHtml}</div>
    `;

    const newSearch = root.querySelector('#queue-search');
    if (hadFocus && newSearch) {
      newSearch.focus();
      if (caret !== null) newSearch.setSelectionRange(caret, caret);
    }

    root.querySelector('#queue-search').addEventListener('input', (e) => {
      state.queueSearch = e.target.value;
      renderQueue();
    });
    root.querySelector('#queue-channel-filter').addEventListener('change', (e) => {
      state.queueChannelFilter = e.target.value;
      renderQueue();
    });
    root.querySelector('#queue-new-btn').addEventListener('click', () => openComposer());
    root.querySelectorAll('[data-edit-post]').forEach((b) =>
      b.addEventListener('click', () => openComposer({ postId: b.getAttribute('data-edit-post') }))
    );
    root.querySelectorAll('[data-next-slot]').forEach((b) =>
      b.addEventListener('click', async () => {
        try {
          const r = await api(`/api/targets/${encodeURIComponent(b.getAttribute('data-next-slot'))}/next-slot`, { method: 'POST' });
          toast(`Dijadwalkan ke ${r.scheduledLocal.dateKey} ${r.scheduledLocal.timeKey} ${state.tzLabel}.`, 'success');
          await refreshAll();
        } catch (err) {
          toast(err.message, 'error');
        }
      })
    );
    root.querySelectorAll('[data-pub-now]').forEach((b) =>
      b.addEventListener('click', async () => {
        try {
          if (!confirm('Proses sekarang sesuai mode channel? Channel LIVE akan menerbitkan konten.')) return;
          const r = await api(`/api/targets/${encodeURIComponent(b.getAttribute('data-pub-now'))}/publish-now`, { method: 'POST' });
          toast(r.message || 'Diproses.', 'success');
          await refreshAll();
        } catch (err) {
          toast(err.message, 'error');
          await refreshAll();
        }
      })
    );
    root.querySelectorAll('[data-retry-target]').forEach((b) =>
      b.addEventListener('click', async () => {
        try {
          if (!confirm('Pastikan postingan belum tayang. Coba kirim ulang sekarang?')) return;
          const r = await api(`/api/targets/${encodeURIComponent(b.getAttribute('data-retry-target'))}/retry`, { method: 'POST' });
          toast(r.message || 'Berhasil dicoba ulang.', 'success');
          await refreshAll();
        } catch (err) {
          toast(err.message, 'error');
          await refreshAll();
        }
      })
    );
    root.querySelectorAll('[data-metrics-target]').forEach((b) =>
      b.addEventListener('click', () => openMetricsModal(b.getAttribute('data-metrics-target')))
    );
    root.querySelectorAll('[data-del-target]').forEach((b) =>
      b.addEventListener('click', async () => {
        if (!confirm('Hapus target postingan ini?')) return;
        try {
          await api(`/api/targets/${encodeURIComponent(b.getAttribute('data-del-target'))}`, { method: 'DELETE' });
          toast('Target dihapus.', 'success');
          await refreshAll();
        } catch (err) {
          toast(err.message, 'error');
        }
      })
    );
  }

  function renderMedia() {
    const root = document.getElementById('view-media');
    const gridHtml = state.media.length
      ? `<div class="media-grid">
          ${state.media
            .map((m) => {
              const preview =
                m.mediaKind === 'image'
                  ? `<img src="${esc(safeUrl(m.url))}" alt="${esc(m.altText || m.originalName)}" loading="lazy" />`
                  : `<video src="${esc(safeUrl(m.url))}" muted preload="metadata"></video>`;
              const dim = m.width && m.height ? `${m.width}x${m.height}` : m.mediaKind.toUpperCase();
              const dur = m.durationSec ? ` · ${m.durationSec}s` : '';
              return `<div class="media-card">
                <div class="media-thumb-box">${preview}</div>
                <div class="media-info">
                  <div class="media-name" title="${esc(m.originalName)}">${esc(m.originalName)}</div>
                  <div class="media-meta">${esc(dim)}${esc(dur)} · ${esc(formatBytes(m.sizeBytes))}</div>
                  <div class="media-meta">Dipakai: ${m.usageCount} post</div>
                  <div class="media-card-actions">
                    <button type="button" class="link-quiet" data-use-media="${esc(m.id)}">Pakai di Post</button>
                    <button type="button" class="btn btn-danger-quiet btn-sm" data-del-media="${esc(m.id)}" aria-label="Hapus media">${window.ICONS.trash}</button>
                  </div>
                </div>
              </div>`;
            })
            .join('')}
        </div>`
      : `<div class="empty-state">
          <strong>Pustaka media masih kosong.</strong>
          Unggah gambar sampul (JPG/PNG/WebP) atau video pendek (MP4/MOV) untuk langsung dipasang ke Composer.
        </div>`;

    root.innerHTML = `
      <div class="upload-dropzone" id="media-dropzone">
        <div>
          <strong class="media-upload-title">Seret file ke sini atau unggah dari Mac</strong>
          <span class="media-upload-subtitle">PNG, JPG, WebP, GIF, MP4, MOV · diverifikasi magic-byte · maks 50 MB per file.</span>
        </div>
        <label class="btn btn-primary upload-label">
          <span>${window.ICONS.upload}</span>
          <span>Pilih File</span>
          <input type="file" id="media-page-upload" accept="image/png,image/jpeg,image/webp,image/gif,video/mp4,video/quicktime" multiple hidden />
        </label>
      </div>
      ${gridHtml}
    `;

    const dz = root.querySelector('#media-dropzone');
    dz.addEventListener('dragover', (e) => {
      e.preventDefault();
      dz.classList.add('drag-over');
    });
    dz.addEventListener('dragleave', () => dz.classList.remove('drag-over'));
    dz.addEventListener('drop', (e) => {
      e.preventDefault();
      dz.classList.remove('drag-over');
      handleMediaUploadFiles(e.dataTransfer.files);
    });
    root.querySelector('#media-page-upload').addEventListener('change', (e) => handleMediaUploadFiles(e.target.files));

    root.querySelectorAll('[data-use-media]').forEach((b) =>
      b.addEventListener('click', () => {
        const m = state.media.find((x) => x.id === b.getAttribute('data-use-media'));
        openComposer({ preloadMedia: m ? [m] : [] });
      })
    );
    root.querySelectorAll('[data-del-media]').forEach((b) =>
      b.addEventListener('click', async () => {
        if (!confirm('Hapus file media ini dari disk?')) return;
        try {
          await api(`/api/media/${encodeURIComponent(b.getAttribute('data-del-media'))}`, { method: 'DELETE' });
          toast('Media dihapus.', 'success');
          await refreshAll();
        } catch (err) {
          toast(err.message, 'error');
        }
      })
    );
  }

  async function handleMediaUploadFiles(fileList, attachToComposer = false) {
    const files = Array.from(fileList || []);
    if (!files.length) return;
    let uploaded = 0;
    for (const file of files) {
      try {
        const res = await api('/api/media/upload', {
          method: 'POST',
          headers: {
            'Content-Type': file.type || 'application/octet-stream',
            'X-Filename': encodeURIComponent(file.name),
          },
          body: file,
        });
        uploaded++;
        if (attachToComposer && !state.composer.media.some((m) => m.id === res.media.id)) {
          state.composer.media.push(res.media);
        }
      } catch (err) {
        toast(`Gagal unggah ${file.name}: ${err.message}`, 'error');
      }
    }
    if (uploaded > 0) {
      toast(`${uploaded} file berhasil disimpan ke pustaka.`, 'success');
      await refreshAll();
      if (attachToComposer) {
        renderComposerMediaStrip();
        renderComposerValidationAndPreview();
      }
    }
  }

  function metaPanel() {
    return `<section class="toolbar-card hub-meta">
      <div><h3>Hubungkan akun Meta</h3>
      <p>Pilih akun untuk publikasi langsung. Channel simulasi tetap terpisah.</p></div>
      <div class="hub-meta-grid">${Object.entries(state.meta || {}).map(([provider,app])=>{
        const fb = provider === 'facebook';
        return `<div class="hub-provider">
          <strong>${fb?'Facebook Page & Instagram':'Threads'}</strong>
          <p>${fb?'Gunakan akun Instagram profesional yang tertaut ke Halaman Facebook.':'Gunakan kredensial Threads dari dasbor Meta.'}</p>
          ${app.ready?`<a class="btn btn-primary btn-sm" href="/auth/meta/${provider}/start">Hubungkan ${fb?'lewat Facebook':'Threads'}</a>`:''}
          <details ${app.ready?'':'open'}><summary>${app.ready?'Pengaturan aplikasi':'Siapkan aplikasi'}</summary>
          <p>Di <a target="_blank" rel="noreferrer" href="https://developers.facebook.com/apps/">Meta for Developers</a>, daftarkan URL pengalihan ini.</p>
          <code>${esc(app.callback)}</code>
          <form data-meta-app="${provider}" autocomplete="off">
            <label>App ID<input class="input" name="client" inputmode="numeric" required pattern="[0-9]{5,32}"></label>
            <label>App Secret<input class="input" name="secret" type="password" autocomplete="new-password" required minlength="16"></label>
            <button type="submit" class="btn btn-quiet btn-sm">Simpan kredensial</button>
          </form></details>
        </div>`;
      }).join('')}</div>
      <div id="meta-choices"></div></section>`;
  }

  async function bindMeta(root) {
    const post = (action,json)=>api('/api/meta/'+action,{method:'POST',json});
    root.querySelectorAll('[data-meta-app]').forEach(form=>form.onsubmit=async e=>{
      e.preventDefault();
      const data = new FormData(form);
      try {
        await post('app',{provider:form.dataset.metaApp,id:data.get('client').trim(),secret:data.get('secret').trim()});
        form.reset();
        await refreshAll();
        toast('Kredensial tersimpan. Lanjutkan dengan Hubungkan.','success');
      } catch(err){ toast(err.message,'error'); }
    });
    root.querySelectorAll('[data-disconnect]').forEach(b=>b.onclick=async()=>{
      if (!confirm('Putuskan koneksi lokal dan nonaktifkan channel ini?')) return;
      try { await post('disconnect',{channelId:b.dataset.disconnect}); await refreshAll(); }
      catch(err){toast(err.message,'error');}
    });
    const panel=root.querySelector('#meta-choices');
    try {
      const {accounts}=await api('/api/meta/accounts');
      if (!accounts.length) return;
      panel.innerHTML='<strong>Pilih tujuan publikasi</strong>'+accounts.map((a,i)=>
        `<div class="hub-choice"><span>${esc(a.platform)} · ${esc(a.name)}</span>
        <button class="btn btn-primary btn-sm" data-choice="${i}">Aktifkan channel live</button></div>`).join('');
      panel.querySelectorAll('[data-choice]').forEach(b=>b.onclick=async()=>{
        const {platform,id}=accounts[Number(b.dataset.choice)];
        b.disabled=true;
        try {
          await post('connect',{platform,id}); await refreshAll();
          toast('Akun terhubung. Atur slot atau buat postingan.','success');
        } catch(err){b.disabled=false;toast(err.message,'error');}
      });
    } catch(err){toast(err.message,'error');}
  }

  function deliveryLabel(t) {
    if (t.status!=='published') return STATUS_LABELS[t.status] || t.status;
    return {dry_run:'Simulasi',webhook:'Dikirim ke webhook',live:'Terbit'}[t.publishMode] || 'Diproses';
  }

  function renderChannels() {
    const root = document.getElementById('view-channels');
    const cardsHtml = state.channels
      .map((c) => {
        const modeBadgeCls = c.effectiveMode === 'dry_run' ? 'status-draft' : 'status-scheduled';
        const modeText = c.effectiveMode === 'dry_run' ? 'Simulasi Aman' : c.effectiveMode.toUpperCase();
        const slotsHtml = c.slots.length
          ? c.slots
              .map(
                (s) => `<span class="slot-pill">${esc(DAYS_SHORT[s.dayOfWeek])} ${esc(s.timeHhmm)}
                <button type="button" data-del-slot="${esc(s.id)}" aria-label="Hapus slot">&times;</button></span>`
              )
              .join('')
          : `<span class="slots-empty">Belum ada slot mingguan.</span>`;
        return `<article class="channel-card">
          <div class="channel-card-top">
            <span class="plat-badge" style="width:36px;height:36px;font-size:12px;${window.platformDotStyle(c.color)}">${esc(c.shortLabel)}</span>
            <div class="channel-card-identity">
              <h3 class="channel-card-title">${esc(c.name)}</h3>
              <p class="channel-card-handle">${esc(c.handle || c.platformLabel)} · ${esc(c.brandGroup)}</p>
            </div>
            <span class="status-pill ${modeBadgeCls}">${esc(modeText)}</span>
          </div>

          <div class="channel-kv">
            <div><strong>${c.counts.draft}</strong><span>Draft</span></div>
            <div><strong>${c.counts.scheduled}</strong><span>Terjadwal</span></div>
            <div><strong>${c.counts.published}</strong><span>Terbit</span></div>
          </div>

          <div class="channel-api-status">
            <strong>Status API:</strong> ${esc(c.effectiveReason)}
            ${
              c.envTokenKey === "META_OAUTH" ? (c.tokenConfigured ? `<br><button class="btn btn-danger-quiet btn-sm" data-disconnect="${esc(c.id)}">Putuskan koneksi</button>` : "") : c.envTokenKey
                ? `<br /><span class="mono">ENV: ${esc(c.envTokenKey)} (${c.tokenConfigured ? 'terdeteksi' : 'kosong'})</span>`
                : ''
            }
          </div>

          <div>
            <div class="field-head field-head-spaced">
              <span class="field-label">Slot Antrean (${esc(state.tzLabel)})</span>
            </div>
            <div class="slots-list">${slotsHtml}</div>
          </div>

          <div class="channel-card-actions">
            <button type="button" class="btn btn-quiet btn-sm" data-edit-ch="${esc(c.id)}">Atur Akun &amp; Slot</button>
            <button type="button" class="btn btn-quiet btn-sm" data-compose-ch="${esc(c.id)}">Buat Post</button>
          </div>
        </article>`;
      })
      .join('');

    const rt = state.runtime || {};
    const rtPills = [
      `<span class="slot-pill" title="Origin publik HTTPS untuk mediaUrls">Media Publik: ${rt.publicBaseUrlConfigured ? esc(rt.publicBaseUrlOrigin) : 'belum diatur'}</span>`,
      `<span class="slot-pill" title="HMAC signing untuk /api/public/media">Signed URL: ${rt.publicMediaSigned ? 'aktif' : 'nonaktif'}</span>`,
      `<span class="slot-pill" title="HMAC signature X-SosmedHub-Signature">Webhook Secret: ${rt.webhookSecretConfigured ? 'aktif' : 'kosong'}</span>`,
      `<span class="slot-pill" title="Opt-in ALLOW_LOCAL_WEBHOOKS untuk n8n Docker/LAN/Tailscale">Local n8n: ${rt.allowLocalWebhooks ? 'diizinkan' : 'HTTPS saja'}</span>`,
      `<span class="slot-pill">Graph: ${esc(rt.metaGraphVersion || 'v27.0')}</span>`,
    ].join('');

    root.innerHTML = `
      <div class="toolbar-card channels-toolbar">
        <div class="channels-toolbar-head">
          <div class="channels-notice">
            Token OAuth dienkripsi di server. Gunakan channel LIVE untuk publikasi langsung.
          </div>
          <button type="button" class="btn btn-primary btn-sm" id="btn-add-channel">+ Tambah Channel</button>
        </div>
        <div class="slots-list slots-list-tight">${rtPills}</div>
      </div>
      ${metaPanel()}
      <div class="channels-grid">${cardsHtml}</div>
    `;

    bindMeta(root);
    root.querySelector('#btn-add-channel').addEventListener('click', () => openChannelModal(null));
    root.querySelectorAll('[data-edit-ch]').forEach((b) =>
      b.addEventListener('click', () => openChannelModal(b.getAttribute('data-edit-ch')))
    );
    root.querySelectorAll('[data-compose-ch]').forEach((b) =>
      b.addEventListener('click', () => openComposer({ channelId: b.getAttribute('data-compose-ch') }))
    );
    root.querySelectorAll('[data-del-slot]').forEach((b) =>
      b.addEventListener('click', async () => {
        try {
          await api(`/api/slots/${encodeURIComponent(b.getAttribute('data-del-slot'))}`, { method: 'DELETE' });
          toast('Slot dihapus.', 'success');
          await refreshAll();
        } catch (err) {
          toast(err.message, 'error');
        }
      })
    );
  }

  function renderAnalytics() {
    const root = document.getElementById('view-analytics');
    const a = state.analytics || { byStatus: {}, byPlatform: [], next7Days: [], totalViews: 0, overallEngagementRate: null };
    const maxDay = Math.max(1, ...a.next7Days.map((d) => d.count));
    const barsHtml = a.next7Days
      .map((d, i) => {
        const w = 44;
        const gap = 16;
        const x = 18 + i * (w + gap);
        const h = Math.round((d.count / maxDay) * 110);
        const y = 132 - h;
        return `<g>
          <rect x="${x}" y="22" width="${w}" height="110" rx="6" fill="var(--bg-subtle)" />
          <rect x="${x}" y="${y}" width="${w}" height="${h}" rx="6" fill="${d.count > 0 ? 'var(--accent)' : 'transparent'}" />
          <text x="${x + w / 2}" y="${Math.max(16, y - 5)}" text-anchor="middle" font-family="var(--font-mono)" font-size="11" font-weight="700" fill="var(--ink)">${d.count}</text>
          <text x="${x + w / 2}" y="150" text-anchor="middle" font-family="var(--font-mono)" font-size="11" fill="var(--ink-secondary)">${esc(d.label)}</text>
        </g>`;
      })
      .join('');

    const platRowsHtml = a.byPlatform.length
      ? a.byPlatform
          .map(
            (r) => `<tr>
              <td><span class="inline-actions inline-actions-tight"><span class="plat-badge plat-badge-sm" style="${window.platformDotStyle(r.color)}">${esc(getPlatformSpec(r.platform).shortLabel)}</span>${esc(r.label)}</span></td>
              <td class="num">${r.draft}</td>
              <td class="num">${r.scheduled}</td>
              <td class="num">${r.published}</td>
              <td class="num">${r.views.toLocaleString('id-ID')}</td>
              <td class="num">${r.engagementRate !== null ? `${r.engagementRate}%` : '—'}</td>
            </tr>`
          )
          .join('')
      : `<tr><td colspan="6" class="table-empty">Belum ada data platform.</td></tr>`;

    const logsHtml = state.logs.length
      ? state.logs
          .map(
            (l) => `<tr>
              <td class="mono nowrap">${esc(l.createdLocal ? `${l.createdLocal.dateKey} ${l.createdLocal.timeKey}` : l.createdAt)}</td>
              <td class="mono">${esc(l.platform)}</td>
              <td><span class="status-pill ${l.status === 'published' ? 'status-published' : 'status-failed'}">${esc(l.mode)}</span></td>
              <td class="mono muted-text">${esc(l.payloadHash || '—')}</td>
              <td>${esc(l.message)}</td>
            </tr>`
          )
          .join('')
      : `<tr><td colspan="5" class="table-empty">Belum ada log eksekusi. Jalankan Dry-Run atau jadwalkan postingan.</td></tr>`;

    root.innerHTML = `
      <div class="kpi-row">
        <div class="kpi-card">
          <div class="kpi-label">Terjadwal</div>
          <div class="kpi-val">${a.byStatus.scheduled || 0}</div>
          <div class="kpi-note">Menunggu waktu ${esc(state.tzLabel)}</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">Terbit</div>
          <div class="kpi-val">${a.byStatus.published || 0}</div>
          <div class="kpi-note">${a.byStatus.simulated || 0} simulasi · ${a.byStatus.forwarded || 0} webhook</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">Total Tayangan (Input Manual)</div>
          <div class="kpi-val">${a.totalViews.toLocaleString('id-ID')}</div>
          <div class="kpi-note">Bukan estimasi otomatis</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">Engagement Rate</div>
          <div class="kpi-val">${a.overallEngagementRate !== null ? `${a.overallEngagementRate}%` : '—'}</div>
          <div class="kpi-note">${a.totalViews > 0 ? 'Interaksi / Tayangan' : 'Isi metrik post terbit'}</div>
        </div>
      </div>

      <div class="analytics-split">
        <div class="panel-card">
          <h3>Distribusi per Platform (Database Lokal)</h3>
          <div class="table-scroll">
            <table class="data-table">
              <thead><tr><th>Platform</th><th class="num">Draft</th><th class="num">Jadwal</th><th class="num">Terbit</th><th class="num">Views</th><th class="num">ER</th></tr></thead>
              <tbody>${platRowsHtml}</tbody>
            </table>
          </div>
        </div>

        <div class="panel-card">
          <h3>Cakupan Jadwal 7 Hari ke Depan (${esc(state.tzLabel)})</h3>
          <svg viewBox="0 0 440 162" width="100%" height="162" role="img" aria-label="Grafik batang jumlah postingan 7 hari ke depan">
            ${barsHtml}
          </svg>
        </div>
      </div>

      <div class="panel-card">
        <h3>Log Audit Publikasi Terbaru</h3>
        <div class="table-scroll">
          <table class="data-table">
            <thead><tr><th>Waktu (${esc(state.tzLabel)})</th><th>Platform</th><th>Mode</th><th>Hash</th><th>Catatan</th></tr></thead>
            <tbody>${logsHtml}</tbody>
          </table>
        </div>
      </div>
    `;
  }

  /* ================== COMPOSER ================== */
  function openComposer({ postId = null, presetDate = null, channelId = null, preloadMedia = [], importedBundle = null } = {}) {
    const modal = document.getElementById('composer-modal');
    const titleEl = document.getElementById('composer-title');
    const pillarEl = document.getElementById('composer-pillar');
    const capEl = document.getElementById('composer-caption');
    const fcEl = document.getElementById('composer-first-comment');
    const dtEl = document.getElementById('composer-schedule-dt');
    const aiPromptEl = document.getElementById('composer-ai-prompt');
    const aiStatusEl = document.getElementById('composer-ai-status');

    state.composer = {
      editingPostId: null,
      selectedChannelIds: [],
      overrides: {},
      activeOverrideTab: 'global',
      activePreviewChannelId: null,
      media: [...preloadMedia],
      existingTargets: [],
    };

    if (postId) {
      const post = state.posts.find((p) => p.id === postId);
      if (!post) return;
      state.composer.editingPostId = post.id;
      state.composer.existingTargets = post.targets;
      state.composer.selectedChannelIds = post.targets.map((t) => t.channelId);
      state.composer.media = [...post.media];
      for (const t of post.targets) {
        if (t.captionOverride !== null || t.titleOverride !== null || t.firstCommentOverride !== null) {
          state.composer.overrides[t.channelId] = {
            caption: t.captionOverride ?? '',
            title: t.titleOverride ?? '',
            firstComment: t.firstCommentOverride ?? '',
          };
        }
      }
      titleEl.value = post.title;
      pillarEl.value = post.pillar || 'Umum';
      capEl.value = post.globalCaption;
      fcEl.value = post.firstComment;
      const firstSched = post.targets.find((t) => t.scheduledLocal)?.scheduledLocal;
      dtEl.value = firstSched ? firstSched.isoLocal : defaultNextLocalDatetime(presetDate);
      document.getElementById('composer-heading').textContent = 'Edit Postingan';
      document.getElementById('btn-composer-delete').hidden = false;
      document.getElementById('btn-composer-duplicate').hidden = false;
    } else {
      const savedDraft = !importedBundle && !channelId ? readComposerDraft() : null;
      titleEl.value = savedDraft?.title || importedBundle?.title || '';
      pillarEl.value = savedDraft?.pillar || 'Edukasi Teknologi';
      capEl.value = savedDraft?.caption || importedBundle?.caption || '';
      fcEl.value = savedDraft?.firstComment || '';
      dtEl.value = savedDraft?.scheduledLocal || defaultNextLocalDatetime(presetDate);
      aiPromptEl.value = savedDraft?.aiPrompt || '';
      if (savedDraft?.aiTone) document.getElementById('composer-ai-tone').value = savedDraft.aiTone;
      if (savedDraft?.overrides && typeof savedDraft.overrides === 'object') state.composer.overrides = savedDraft.overrides;
      if (Array.isArray(savedDraft?.media)) state.composer.media = savedDraft.media;
      if (importedBundle?.media?.length) state.composer.media = [...importedBundle.media];
      if (Array.isArray(savedDraft?.selectedChannelIds)) state.composer.selectedChannelIds = savedDraft.selectedChannelIds.filter((id) => state.channels.some((channel) => channel.id === id));
      if (!state.composer.selectedChannelIds.length) {
        if (channelId) state.composer.selectedChannelIds = [channelId];
        else if (state.channels.some(c=>c.active)) state.composer.selectedChannelIds = [(state.channels.find(c=>c.active && c.effectiveMode==="live") || state.channels.find(c=>c.active)).id];
      }
      document.getElementById('composer-heading').textContent = importedBundle ? 'Draft dari Siap Upload' : savedDraft ? 'Lanjutkan Draft' : 'Buat Postingan Baru';
      document.getElementById('btn-composer-delete').hidden = true;
      document.getElementById('btn-composer-duplicate').hidden = true;
    }

    state.composer.activePreviewChannelId = state.composer.selectedChannelIds[0] || state.channels[0]?.id || null;
    aiPromptEl.value = '';
    aiStatusEl.hidden = true;
    aiStatusEl.textContent = '';
    const aiErrorEl = document.getElementById('composer-ai-error');
    aiErrorEl.hidden = true;
    aiErrorEl.textContent = '';
    document.getElementById('btn-ai-improve').disabled = !capEl.value.trim();
    capEl.dataset.globalCache = capEl.value;
    renderComposerChannels();
    renderComposerOverrideTabs();
    syncCaptionInputFromActiveTab();
    renderComposerMediaStrip();
    renderComposerValidationAndPreview();
    showModal(modal);
    titleEl.focus();
  }

  function defaultNextLocalDatetime(presetDate) {
    if (presetDate) return `${presetDate}T19:00`;
    const base = state.nowLocal || { year: 2026, month: 12, day: 28 };
    const tmr = makeDateKey(base.year, base.month, base.day + 1);
    return `${tmr.key}T19:00`;
  }

  function renderComposerChannels() {
    const wrap = document.getElementById('composer-channels');
    wrap.innerHTML = state.channels.filter(c=>c.active)
      .map((c) => {
        const sel = state.composer.selectedChannelIds.includes(c.id);
        return `<button type="button" class="ch-check ${sel ? 'selected' : ''}" data-toggle-ch="${esc(c.id)}" aria-pressed="${sel}">
          <span class="plat-badge plat-badge-sm" style="${window.platformDotStyle(c.color)}">${esc(c.shortLabel)}</span>
          ${esc(c.name)} · ${c.effectiveMode==='dry_run'?'Simulasi':esc(c.effectiveMode.toUpperCase())}
        </button>`;
      })
      .join('');
    wrap.querySelectorAll('[data-toggle-ch]').forEach((b) => {
      b.addEventListener('click', () => {
        const id = b.getAttribute('data-toggle-ch');
        const idx = state.composer.selectedChannelIds.indexOf(id);
        if (idx >= 0) {
          state.composer.selectedChannelIds.splice(idx, 1);
          if (state.composer.activeOverrideTab === id) state.composer.activeOverrideTab = 'global';
        } else {
          state.composer.selectedChannelIds.push(id);
        }
        if (!state.composer.selectedChannelIds.includes(state.composer.activePreviewChannelId)) {
          state.composer.activePreviewChannelId = state.composer.selectedChannelIds[0] || null;
        }
        renderComposerChannels();
        renderComposerOverrideTabs();
        syncCaptionInputFromActiveTab();
        renderComposerValidationAndPreview();
        persistComposerDraft();
      });
    });
  }

  function composerTabId(value) {
    return `composer-tab-${String(value).replace(/[^a-zA-Z0-9_-]/g, '-')}`;
  }

  function renderComposerOverrideTabs() {
    const bar = document.getElementById('composer-override-tabs');
    const selected = state.composer.selectedChannelIds
      .map((id) => state.channels.find((c) => c.id === id))
      .filter(Boolean);
    const values = ['global', ...selected.map((c) => c.id)];
    const tabs = [
      `<button type="button" role="tab" id="${composerTabId('global')}" aria-controls="composer-caption-panel" aria-selected="${state.composer.activeOverrideTab === 'global'}" tabindex="${state.composer.activeOverrideTab === 'global' ? '0' : '-1'}" class="override-tab ${state.composer.activeOverrideTab === 'global' ? 'active' : ''}" data-ov-tab="global">Caption Global</button>`,
      ...selected.map((c) => {
        const active = state.composer.activeOverrideTab === c.id;
        const hasOv = Boolean(state.composer.overrides[c.id]?.caption);
        return `<button type="button" role="tab" id="${composerTabId(c.id)}" aria-controls="composer-caption-panel" aria-selected="${active}" tabindex="${active ? '0' : '-1'}" class="override-tab ${active ? 'active' : ''}" data-ov-tab="${esc(c.id)}">
          ${esc(c.shortLabel)}${hasOv ? ' •' : ''}
        </button>`;
      }),
    ];
    bar.innerHTML = tabs.join('');
    const activate = (value, focus = false) => {
      state.composer.activeOverrideTab = value;
      if (value !== 'global') state.composer.activePreviewChannelId = value;
      renderComposerOverrideTabs();
      syncCaptionInputFromActiveTab();
      renderComposerValidationAndPreview();
      if (focus) document.getElementById(composerTabId(value))?.focus();
    };
    bar.querySelectorAll('[data-ov-tab]').forEach((button) => {
      button.addEventListener('click', () => activate(button.getAttribute('data-ov-tab')));
      button.addEventListener('keydown', (event) => {
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
        event.preventDefault();
        const current = values.indexOf(button.getAttribute('data-ov-tab'));
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? values.length - 1 : (current + (event.key === 'ArrowRight' ? 1 : -1) + values.length) % values.length;
        activate(values[next], true);
      });
    });
    const panel = document.getElementById('composer-caption-panel');
    if (panel) panel.setAttribute('aria-labelledby', composerTabId(state.composer.activeOverrideTab));
  }

  function syncCaptionInputFromActiveTab() {
    const capEl = document.getElementById('composer-caption');
    const lbl = document.getElementById('composer-caption-label');
    const hint = document.getElementById('composer-override-hint');
    if (state.composer.activeOverrideTab === 'global') {
      lbl.textContent = 'Caption Global';
      hint.hidden = true;
      capEl.value = capEl.dataset.globalCache ?? capEl.value;
    } else {
      const ch = state.channels.find((c) => c.id === state.composer.activeOverrideTab);
      lbl.textContent = `Caption Khusus ${ch ? ch.name : ''}`;
      hint.hidden = false;
      capEl.value = state.composer.overrides[state.composer.activeOverrideTab]?.caption || '';
    }
  }

  function getGlobalCaption() {
    const capEl = document.getElementById('composer-caption');
    if (state.composer.activeOverrideTab === 'global') return capEl.value;
    return capEl.dataset.globalCache ?? '';
  }

  async function generateComposerWithAi(mode = 'generate') {
    const promptEl = document.getElementById('composer-ai-prompt');
    const statusEl = document.getElementById('composer-ai-status');
    const errorEl = document.getElementById('composer-ai-error');
    const generateBtn = document.getElementById('btn-ai-generate');
    const improveBtn = document.getElementById('btn-ai-improve');
    const topic = promptEl.value.trim();
    const currentCaption = getGlobalCaption().trim();
    if (!topic && !currentCaption) {
      statusEl.hidden = true;
      errorEl.hidden = false;
      errorEl.textContent = 'Isi topik atau caption terlebih dahulu.';
      return;
    }

    generateBtn.disabled = true;
    improveBtn.disabled = true;
    errorEl.hidden = true;
    errorEl.textContent = '';
    statusEl.hidden = false;
    statusEl.textContent = 'AI sedang menyusun konten...';
    try {
      const selected = state.channels.filter((channel) => state.composer.selectedChannelIds.includes(channel.id));
      const result = await api('/api/ai/generate', {
        method: 'POST',
        json: {
          topic,
          currentCaption,
          currentTitle: document.getElementById('composer-title').value.trim(),
          platform: selected.map((channel) => channel.platformLabel || channel.platform).join(', '),
          tone: document.getElementById('composer-ai-tone').value,
          format: mode,
        },
      });
      const hashtags = Array.isArray(result.hashtags)
        ? result.hashtags.map((tag) => String(tag).trim()).filter(Boolean).map((tag) => tag.startsWith('#') ? tag : `#${tag}`).join(' ')
        : '';
      const caption = result.caption ? `${result.caption.trim()}${hashtags ? `\\n\\n${hashtags}` : ''}` : currentCaption;
      state.composer.activeOverrideTab = 'global';
      document.getElementById('composer-title').value = result.title || document.getElementById('composer-title').value;
      document.getElementById('composer-first-comment').value = result.firstComment || document.getElementById('composer-first-comment').value;
      document.getElementById('composer-caption').dataset.globalCache = caption;
      renderComposerOverrideTabs();
      syncCaptionInputFromActiveTab();
      renderComposerValidationAndPreview();
      statusEl.textContent = 'Konten AI masuk ke Composer. Periksa dan edit sebelum disimpan.';
      document.getElementById('btn-ai-improve').disabled = !caption.trim();
      persistComposerDraft();
    } catch (err) {
      statusEl.hidden = true;
      errorEl.hidden = false;
      errorEl.textContent = err.message || 'AI gagal membuat konten.';
    } finally {
      generateBtn.disabled = false;
      improveBtn.disabled = !getGlobalCaption().trim();
    }
  }

  function renderComposerMediaStrip() {
    const strip = document.getElementById('composer-media-strip');
    if (!state.composer.media.length) {
      strip.innerHTML = `<span class="slots-empty">Belum ada foto/video terlampir.</span>`;
      return;
    }
    strip.innerHTML = state.composer.media
      .map(
        (m) => `<div class="media-chip" title="${esc(m.original_name || m.originalName)}">
          ${
            (m.media_kind || m.mediaKind) === 'image'
              ? `<img src="${esc(safeUrl(m.url))}" alt="${esc(m.original_name || m.originalName || 'Media terlampir')}" />`
              : `<video src="${esc(safeUrl(m.url))}" muted preload="metadata"></video>`
          }
          <button type="button" data-rm-med="${esc(m.id)}" aria-label="Lepas media">&times;</button>
        </div>`
      )
      .join('');
    strip.querySelectorAll('[data-rm-med]').forEach((b) =>
      b.addEventListener('click', () => {
        const id = b.getAttribute('data-rm-med');
        state.composer.media = state.composer.media.filter((x) => x.id !== id);
        renderComposerMediaStrip();
        renderComposerValidationAndPreview();
      })
    );
  }

  function renderComposerValidationAndPreview() {
    const globalCap = getGlobalCaption();
    const titleVal = document.getElementById('composer-title').value;
    const fcVal = document.getElementById('composer-first-comment').value;
    const mediaCount = state.composer.media.length;

    const selected = state.composer.selectedChannelIds
      .map((id) => state.channels.find((c) => c.id === id))
      .filter(Boolean);

    // Counters for active tab
    const activeCh =
      state.composer.activeOverrideTab !== 'global'
        ? state.channels.find((c) => c.id === state.composer.activeOverrideTab)
        : selected[0];
    const activeText =
      state.composer.activeOverrideTab === 'global'
        ? globalCap
        : state.composer.overrides[state.composer.activeOverrideTab]?.caption || globalCap;
    const charLen = [...activeText].length;
    const hashLen = countHashtags(activeText);
    const activeSpec = activeCh ? getPlatformSpec(activeCh.platform) : null;
    const countersEl = document.getElementById('composer-counters');
    const overClass = activeSpec && charLen > activeSpec.captionLimit ? 'over' : '';
    countersEl.innerHTML = `<span class="${overClass}">${charLen}${activeSpec ? `/${activeSpec.captionLimit}` : ''} karakter</span><span>${hashLen} hashtag</span>`;

    // Validation messages
    const errors = [];
    const warnings = [];
    for (const ch of selected) {
      const sp = getPlatformSpec(ch.platform);
      const effCap = state.composer.overrides[ch.id]?.caption || globalCap;
      const effLen = [...effCap].length;
      if (!effCap.trim() && mediaCount === 0) errors.push(`${ch.name}: Caption kosong dan belum ada media.`);
      if (effLen > sp.captionLimit) errors.push(`${ch.name}: Melebihi batas ${sp.captionLimit} karakter (${effLen}).`);
      if (sp.titleLimit > 0 && [...titleVal].length > sp.titleLimit) {
        errors.push(`${ch.name}: Judul melebihi ${sp.titleLimit} karakter.`);
      }
      if (sp.requiresMedia && mediaCount === 0) warnings.push(`${ch.name}: Disarankan melampirkan foto/video.`);
      if (ch.platform === 'instagram' && /\*[^*\n]{1,60}\*/.test(effCap)) {
        warnings.push('Instagram: Hapus tanda *...* karena tampil literal sebagai bintang.');
      }
    }

    const valPanel = document.getElementById('composer-validation');
    if (errors.length || warnings.length) {
      valPanel.hidden = false;
      valPanel.className = `validation-panel ${errors.length ? 'has-err' : 'has-warn'}`;
      valPanel.innerHTML = [...errors, ...warnings].map((m) => `<div>• ${esc(m)}</div>`).join('');
    } else {
      valPanel.hidden = true;
    }

    // Preview tabs
    const pTabs = document.getElementById('preview-tabs');
    if (!selected.length) {
      pTabs.innerHTML = '';
      document.getElementById('composer-preview-stage').innerHTML =
        `<div class="empty-state composer-preview-empty"><strong>Pilih akun tujuan</strong>Pratinjau platform akan muncul di sini.</div>`;
      return;
    }
    if (!selected.some((c) => c.id === state.composer.activePreviewChannelId)) {
      state.composer.activePreviewChannelId = selected[0].id;
    }
    pTabs.innerHTML = selected
      .map(
        (c) => `<button type="button" class="preview-tab ${c.id === state.composer.activePreviewChannelId ? 'active' : ''}" data-prev-ch="${esc(c.id)}">${esc(c.shortLabel)}</button>`
      )
      .join('');
    pTabs.querySelectorAll('[data-prev-ch]').forEach((b) =>
      b.addEventListener('click', () => {
        state.composer.activePreviewChannelId = b.getAttribute('data-prev-ch');
        renderComposerValidationAndPreview();
      })
    );

    const prevCh = selected.find((c) => c.id === state.composer.activePreviewChannelId) || selected[0];
    const prevCap = state.composer.overrides[prevCh.id]?.caption || globalCap;
    const firstMedia = state.composer.media[0];
    const mediaHtml = firstMedia
      ? (firstMedia.media_kind || firstMedia.mediaKind) === 'image'
        ? `<img src="${esc(safeUrl(firstMedia.url))}" alt="Pratinjau media" />`
        : `<video src="${esc(safeUrl(firstMedia.url))}" controls muted></video>`
      : `<div class="preview-media-empty">Belum ada media (${esc(getPlatformSpec(prevCh.platform).preferredAspect)})</div>`;

    document.getElementById('composer-preview-stage').innerHTML = `
      <div class="preview-card">
        <div class="preview-card-header">
          <span class="preview-avatar" style="${window.platformDotStyle(prevCh.color)}">${esc(prevCh.shortLabel)}</span>
          <div>
            <div class="preview-handle">${esc(prevCh.handle || prevCh.name)}</div>
            <div class="preview-meta">${esc(prevCh.platformLabel)} · ${esc(document.getElementById('composer-schedule-dt').value.replace('T', ' ') || 'Draft')} ${esc(state.tzLabel)}</div>
          </div>
        </div>
        ${mediaHtml}
        <div class="preview-body">
          ${prevCh.platform === 'youtube' && titleVal ? `<strong class="preview-youtube-title">${esc(titleVal)}</strong>` : ''}
          <div>${esc(prevCap || 'Caption belum ditulis...')}</div>
        </div>
        ${
          fcVal
            ? `<div class="preview-first-comment"><strong>Komentar pertama:</strong> ${esc(fcVal)}</div>`
            : ''
        }
      </div>
    `;
  }

  async function saveComposer(action) {
    const selectedIds = state.composer.selectedChannelIds;
    if (!selectedIds.length) return toast('Pilih minimal 1 akun tujuan.', 'error');

    const destinations=state.channels.filter(c=>selectedIds.includes(c.id));
    if (action!=='draft' && destinations.some(c=>c.effectiveMode==='blocked'||!c.active)) return toast('Hubungkan ulang akun terlebih dahulu.','error');
    if (action!=='draft' && destinations.some(c=>c.effectiveMode!=='dry_run')) {
      const summary=destinations.map(c=>c.name+' · '+c.effectiveMode.toUpperCase()).join('\n');
      if (!confirm((action==='publish_now'?'Terbitkan sekarang?':'Jadwalkan publikasi otomatis?')+'\n'+summary)) return;
    }
    const globalCaption = getGlobalCaption();
    const title = document.getElementById('composer-title').value.trim();
    const pillar = document.getElementById('composer-pillar').value;
    const firstComment = document.getElementById('composer-first-comment').value;
    const scheduledLocal = document.getElementById('composer-schedule-dt').value;
    const mediaIds = state.composer.media.map((m) => m.id);

    const targets = selectedIds.map((channelId) => {
      const ex = state.composer.existingTargets.find((t) => t.channelId === channelId);
      const ov = state.composer.overrides[channelId] || {};
      return {
        id: ex?.id,
        channelId,
        captionOverride: ov.caption || null,
        scheduledLocal: action === 'schedule' ? scheduledLocal : undefined,
        status: action === 'schedule' ? 'scheduled' : action === 'draft' ? 'draft' : undefined,
        clearSchedule: action === 'draft',
      };
    });

    try {
      if (state.composer.editingPostId) {
        await api(`/api/posts/${encodeURIComponent(state.composer.editingPostId)}`, {
          method: 'PUT',
          json: { title, globalCaption, firstComment, pillar, mediaIds, targets },
        });
        if (action === 'next_slot') {
          const fresh = await api(`/api/posts/${encodeURIComponent(state.composer.editingPostId)}`);
          for (const t of fresh.post.targets) {
            if (t.status !== 'published') {
              await api(`/api/targets/${encodeURIComponent(t.id)}/next-slot`, { method: 'POST' });
            }
          }
        } else if (action === 'publish_now') {
          const fresh = await api(`/api/posts/${encodeURIComponent(state.composer.editingPostId)}`);
          for (const t of fresh.post.targets) {
            if (t.status !== 'published') {
              await api(`/api/targets/${encodeURIComponent(t.id)}/publish-now`, { method: 'POST' });
            }
          }
        }
        toast('Postingan berhasil diperbarui.', 'success');
      } else {
        const created = await api('/api/posts', {
          method: 'POST',
          json: {
            title,
            globalCaption,
            firstComment,
            pillar,
            mediaIds,
            action,
            scheduledLocal: action === 'schedule' ? scheduledLocal : undefined,
            targets,
          },
        });
        const labels = {
          draft: 'Draft tersimpan.',
          schedule: `Jadwal disimpan (${state.tzLabel}).`,
          next_slot: 'Dimasukkan ke slot kosong berikutnya.',
          publish_now: state.livePublishEnabled ? 'Publikasi diproses.' : 'Simulasi Dry-Run selesai & tercatat di log.',
        };
        const failures=created.publishResults?.filter(r=>!r.ok) || [];
        if (failures.length) toast('Periksa antrean: '+(failures[0].error || failures[0].reason),'error');
        else toast(action==='publish_now' ? created.publishResults.map(r=>r.message).join(' · ') : labels[action] || 'Tersimpan.', 'success');
      }
      clearComposerDraft();
      document.getElementById('composer-modal').hidden = true;
      await refreshAll();
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  /* ================== MODALS ================== */
  async function openImporterModal() {
    const modal = document.getElementById('importer-modal');
    const body = document.getElementById('importer-body');
    body.innerHTML = `<p class="modal-loading">Memindai folder lokal...</p>`;
    showModal(modal);
    try {
      const res = await api('/api/importer/scan');
      if (!res.exists) {
        body.innerHTML = `<div class="empty-state"><strong>Folder tidak ditemukan</strong><span class="mono">${esc(res.baseDir)}</span></div>`;
        return;
      }
      if (!res.bundles.length) {
        body.innerHTML = `<div class="empty-state"><strong>Belum ada folder "Siap Upload"</strong>Terdeteksi di <span class="mono">${esc(res.baseDir)}</span>.</div>`;
        return;
      }
      body.innerHTML = `<p class="modal-source">Sumber: <span class="mono">${esc(res.baseDir)}</span> (${res.bundles.length} paket)</p>` +
        res.bundles
          .map(
            (b) => `<div class="bundle-item">
              <div class="bundle-top">
                <strong>${esc(b.episodeName)}</strong>
                <button type="button" class="btn btn-primary btn-sm" data-load-bundle="${esc(b.relFolder)}">Muat ke Draft</button>
              </div>
              <div class="mono bundle-meta">${esc(b.relFolder)} · ${b.mediaCount} media · Caption: ${b.hasCaption ? 'ada' : 'tidak ada'}</div>
              ${b.captionPreview ? `<div class="bundle-caption-preview">${esc(b.captionPreview)}...</div>` : ''}
            </div>`
          )
          .join('');
      body.querySelectorAll('[data-load-bundle]').forEach((btn) =>
        btn.addEventListener('click', async () => {
          try {
            const loaded = await api('/api/importer/load', {
              method: 'POST',
              json: { relFolder: btn.getAttribute('data-load-bundle') },
            });
            modal.hidden = true;
            if (loaded.skipped?.length) {
              toast(`Sebagian dilewati: ${loaded.skipped.join(', ')}`, 'info');
            }
            await refreshAll();
            openComposer({ importedBundle: loaded });
          } catch (err) {
            toast(err.message, 'error');
          }
        })
      );
    } catch (err) {
      body.innerHTML = `<div class="validation-panel has-err">${esc(err.message)}</div>`;
    }
  }

  function openMediaPickerModal() {
    const modal = document.getElementById('media-picker-modal');
    const body = document.getElementById('media-picker-body');
    if (!state.media.length) {
      body.innerHTML = `<div class="empty-state"><strong>Pustaka kosong</strong>Unggah file terlebih dahulu.</div>`;
    } else {
      body.innerHTML = `<div class="media-grid">
        ${state.media
          .map(
            (m) => `<button type="button" class="media-card media-card-button" data-pick-med="${esc(m.id)}">
              <div class="media-thumb-box">
                ${m.mediaKind === 'image' ? `<img src="${esc(safeUrl(m.url))}" alt="${esc(m.originalName || 'Media dari pustaka')}" />` : `<video src="${esc(safeUrl(m.url))}" muted aria-label="${esc(m.originalName || 'Video dari pustaka')}"></video>`}
              </div>
              <div class="media-info"><div class="media-name">${esc(m.originalName)}</div></div>
            </button>`
          )
          .join('')}
      </div>`;
      body.querySelectorAll('[data-pick-med]').forEach((b) =>
        b.addEventListener('click', () => {
          const m = state.media.find((x) => x.id === b.getAttribute('data-pick-med'));
          if (m && !state.composer.media.some((x) => x.id === m.id)) {
            state.composer.media.push(m);
            renderComposerMediaStrip();
            renderComposerValidationAndPreview();
          }
          modal.hidden = true;
        })
      );
    }
    showModal(modal);
  }

  function openChannelModal(channelId) {
    const modal = document.getElementById('channel-modal');
    const body = document.getElementById('channel-modal-body');
    const ch = channelId ? state.channels.find((c) => c.id === channelId) : null;
    document.getElementById('channel-modal-heading').textContent = ch ? `Atur ${ch.name}` : 'Tambah Channel Baru';

    const platOpts = state.platforms
      .map((p) => `<option value="${esc(p.id)}" ${ch?.platform === p.id ? 'selected' : ''}>${esc(p.label)}</option>`)
      .join('');

    const slotsSection = ch
      ? `<div class="slot-add-section">
          <div class="field-label slot-add-label">Tambah Slot Mingguan (${esc(state.tzLabel)})</div>
          <div class="slot-add-controls">
            <select id="slot-dow" class="input slot-day-input">
              ${DAYS_FULL.map((d, i) => `<option value="${i}">${d}</option>`).join('')}
            </select>
            <input type="time" id="slot-time" class="input mono slot-time-input" value="19:00" />
            <button type="button" class="btn btn-quiet" id="btn-add-slot-submit">+ Slot</button>
          </div>
        </div>`
      : '';

    body.innerHTML = `
      <form id="channel-form" class="channel-form">
        <div class="field-row">
          <div class="field">
            <label class="field-label" for="ch-name">Nama Channel</label>
            <input id="ch-name" class="input" required value="${esc(ch?.name || '')}" placeholder="Misal: IG Laptop Murah" />
          </div>
          <div class="field field-sm">
            <label class="field-label" for="ch-plat">Platform</label>
            <select id="ch-plat" class="input" ${ch ? 'disabled' : ''}>${platOpts}</select>
          </div>
        </div>
        <div class="field-row">
          <div class="field">
            <label class="field-label" for="ch-handle">Handle / Nama Halaman</label>
            <input id="ch-handle" class="input" value="${esc(ch?.handle || '')}" placeholder="@username" />
          </div>
          <div class="field field-sm">
            <label class="field-label" for="ch-group">Grup Brand</label>
            <input id="ch-group" class="input" value="${esc(ch?.brandGroup || 'Konten Kreator')}" />
          </div>
        </div>
        <div class="field-row">
          <div class="field">
            <label class="field-label" for="ch-mode">Mode Pengiriman</label>
            <select id="ch-mode" class="input">
              <option value="dry_run" ${ch?.connectionMode === 'dry_run' ? 'selected' : ''}>Simulasi Lokal Aman (Dry-Run)</option>
              <option value="live" ${ch?.connectionMode === 'live' ? 'selected' : ''}>Meta Graph API (via .env)</option>
              <option value="webhook" ${ch?.connectionMode === 'webhook' ? 'selected' : ''}>Webhook HTTPS (n8n / Make)</option>
            </select>
          </div>
          <div class="field field-sm">
            <label class="field-label" for="ch-cap">Batas / Hari</label>
            <input id="ch-cap" type="number" min="1" max="25" class="input mono" value="${esc(ch?.dailyCap || 3)}" />
          </div>
        </div>
        <div class="field-row">
          <div class="field">
            <label class="field-label" for="ch-env-key">Nama Env Variable Token (bukan isi token)</label>
            <input id="ch-env-key" class="input mono" value="${esc(ch?.envTokenKey || '')}" placeholder="IG_ACCESS_TOKEN" />
          </div>
          <div class="field field-sm">
            <label class="field-label" for="ch-ext-id">Account / Page ID</label>
            <input id="ch-ext-id" class="input mono" value="${esc(ch?.accountExternalId || '')}" placeholder="Opsional" />
          </div>
        </div>
        <div class="field">
          <label class="field-label" for="ch-webhook">URL Webhook (HTTPS atau lokal n8n jika ALLOW_LOCAL_WEBHOOKS=true)</label>
          <input id="ch-webhook" type="url" class="input mono" value="${esc(ch?.webhookUrl || '')}" placeholder="https://contoh-n8n.domain/webhook/sosmedhub" />
        </div>
        ${slotsSection}
        <div class="modal-form-actions">
          ${ch ? `<button type="button" class="btn btn-danger-quiet" id="btn-del-channel">Hapus Channel</button>` : '<span></span>'}
          <button type="submit" class="btn btn-primary">${ch ? 'Simpan Perubahan' : 'Buat Channel'}</button>
        </div>
      </form>
    `;

    if (ch?.envTokenKey === 'META_OAUTH') {
      for (const field of ['#ch-mode','#ch-env-key','#ch-ext-id','#ch-webhook']) body.querySelector(field).disabled=true;
      body.querySelector('#ch-mode option[value=live]').textContent='Meta OAuth';
    }
    body.querySelector('#channel-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const payload = {
        platform: body.querySelector('#ch-plat').value,
        name: body.querySelector('#ch-name').value.trim(),
        handle: body.querySelector('#ch-handle').value.trim(),
        brandGroup: body.querySelector('#ch-group').value.trim(),
        connectionMode: body.querySelector('#ch-mode').value,
        dailyCap: Number(body.querySelector('#ch-cap').value) || 3,
        envTokenKey: body.querySelector('#ch-env-key').value.trim(),
        accountExternalId: body.querySelector('#ch-ext-id').value.trim(),
        webhookUrl: body.querySelector('#ch-webhook').value.trim(),
      };
      try {
        if (ch) await api(`/api/channels/${encodeURIComponent(ch.id)}`, { method: 'PUT', json: payload });
        else await api('/api/channels', { method: 'POST', json: payload });
        toast(ch ? 'Channel diperbarui.' : 'Channel ditambahkan.', 'success');
        modal.hidden = true;
        await refreshAll();
      } catch (err) {
        toast(err.message, 'error');
      }
    });

    body.querySelector('#btn-add-slot-submit')?.addEventListener('click', async () => {
      try {
        await api(`/api/channels/${encodeURIComponent(ch.id)}/slots`, {
          method: 'POST',
          json: {
            dayOfWeek: Number(body.querySelector('#slot-dow').value),
            timeHhmm: body.querySelector('#slot-time').value,
          },
        });
        toast('Slot ditambahkan.', 'success');
        await refreshAll();
        openChannelModal(ch.id);
      } catch (err) {
        toast(err.message, 'error');
      }
    });

    body.querySelector('#btn-del-channel')?.addEventListener('click', async () => {
      if (!confirm(`Hapus channel "${ch.name}" beserta seluruh jadwalnya?`)) return;
      try {
        await api(`/api/channels/${encodeURIComponent(ch.id)}`, { method: 'DELETE' });
        toast('Channel dihapus.', 'success');
        modal.hidden = true;
        await refreshAll();
      } catch (err) {
        toast(err.message, 'error');
      }
    });

    showModal(modal);
  }

  function openMetricsModal(targetId) {
    let found = null;
    for (const p of state.posts) {
      const t = p.targets.find((x) => x.id === targetId);
      if (t) { found = { post: p, target: t }; break; }
    }
    if (!found) return;
    const m = found.target.metrics || {};
    const modal = document.getElementById('metrics-modal');
    const body = document.getElementById('metrics-modal-body');
    body.innerHTML = `
      <form id="metrics-form" class="metrics-form">
        <div class="metrics-context">${esc(found.target.channelName)} · ${esc(found.post.title || 'Postingan')}</div>
        <div class="field-row metrics-grid">
          <div class="field"><label class="field-label">Views</label><input id="m-views" type="number" min="0" class="input mono" value="${m.views || 0}" /></div>
          <div class="field"><label class="field-label">Likes</label><input id="m-likes" type="number" min="0" class="input mono" value="${m.likes || 0}" /></div>
          <div class="field"><label class="field-label">Komentar</label><input id="m-comments" type="number" min="0" class="input mono" value="${m.comments || 0}" /></div>
          <div class="field"><label class="field-label">Saves</label><input id="m-saves" type="number" min="0" class="input mono" value="${m.saves || 0}" /></div>
          <div class="field"><label class="field-label">Shares</label><input id="m-shares" type="number" min="0" class="input mono" value="${m.shares || 0}" /></div>
        </div>
        <button type="submit" class="btn btn-primary">Simpan Metrik Aktual</button>
      </form>
    `;
    body.querySelector('#metrics-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        await api(`/api/targets/${encodeURIComponent(targetId)}/metrics`, {
          method: 'PUT',
          json: {
            views: Number(body.querySelector('#m-views').value) || 0,
            likes: Number(body.querySelector('#m-likes').value) || 0,
            comments: Number(body.querySelector('#m-comments').value) || 0,
            saves: Number(body.querySelector('#m-saves').value) || 0,
            shares: Number(body.querySelector('#m-shares').value) || 0,
          },
        });
        toast('Metrik tersimpan.', 'success');
        modal.hidden = true;
        await refreshAll();
      } catch (err) {
        toast(err.message, 'error');
      }
    });
    showModal(modal);
  }

  /* ================== WIRE GLOBAL EVENTS ================== */
  function bindEvents() {
    document.querySelectorAll('#main-nav .nav-item').forEach((btn) =>
      btn.addEventListener('click', () => switchView(btn.getAttribute('data-view')))
    );
    document.getElementById('btn-new-post').addEventListener('click', () => openComposer());
    document.getElementById('btn-new-post-mobile').addEventListener('click', () => openComposer());
    document.getElementById('btn-sidebar-add-channel').addEventListener('click', () => openChannelModal(null));
    document.getElementById('btn-open-importer').addEventListener('click', openImporterModal);
    document.getElementById('btn-run-tick').addEventListener('click', async () => {
      try {
        const res = await api('/api/scheduler/tick', { method: 'POST' });
        toast(res.processed ? `${res.processed} jadwal jatuh tempo diproses.` : 'Tidak ada jadwal yang jatuh tempo saat ini.', 'info');
        await refreshAll();
      } catch (err) {
        toast(err.message, 'error');
      }
    });
    document.getElementById('btn-export-csv').addEventListener('click', () => {
      window.location.href = '/api/export?format=csv';
    });
    document.getElementById('btn-export-json').addEventListener('click', () => {
      window.location.href = '/api/export?format=json';
    });
    document.getElementById('input-import-json').addEventListener('change', async (e) => {
      const f = e.target.files?.[0];
      if (!f) return;
      try {
        const json = JSON.parse(await f.text());
        const r = await api('/api/import', { method: 'POST', json });
        toast(`Impor selesai: ${r.imported.posts} post, ${r.imported.postTargets} target.`, 'success');
        await refreshAll();
      } catch (err) {
        toast(`Gagal impor: ${err.message}`, 'error');
      }
      e.target.value = '';
    });
    document.getElementById('btn-theme-toggle').addEventListener('click', () => {
      const cur = document.documentElement.getAttribute('data-theme') || 'light';
      const next = cur === 'dark' ? 'light' : 'dark';
      document.documentElement.setAttribute('data-theme', next);
      localStorage.setItem('sosmedhub_theme', next);
      updateThemeIcon();
    });

    // Composer bindings
    document.getElementById('btn-close-composer').addEventListener('click', () => {
      hideModal(document.getElementById('composer-modal'));
    });
    document.getElementById('btn-close-reschedule').addEventListener('click', () => {
      hideModal(document.getElementById('reschedule-modal'));
    });
    document.getElementById('btn-cancel-reschedule').addEventListener('click', () => {
      hideModal(document.getElementById('reschedule-modal'));
    });
    document.getElementById('reschedule-form').addEventListener('submit', submitReschedule);
    document.getElementById('btn-select-all-channels').addEventListener('click', () => {
      state.composer.selectedChannelIds = state.channels.filter(c=>c.active).map((c) => c.id);
      renderComposerChannels();
      renderComposerOverrideTabs();
      renderComposerValidationAndPreview();
    });
    document.getElementById('composer-caption').addEventListener('input', (e) => {
      if (state.composer.activeOverrideTab === 'global') {
        e.target.dataset.globalCache = e.target.value;
      } else {
        state.composer.overrides[state.composer.activeOverrideTab] = {
          ...(state.composer.overrides[state.composer.activeOverrideTab] || {}),
          caption: e.target.value,
        };
      }
      renderComposerOverrideTabs();
      renderComposerValidationAndPreview();
      document.getElementById('btn-ai-improve').disabled = !getGlobalCaption().trim();
      persistComposerDraft();
    });
    document.getElementById('composer-title').addEventListener('input', () => {
      renderComposerValidationAndPreview();
      persistComposerDraft();
    });
    document.getElementById('composer-first-comment').addEventListener('input', () => {
      renderComposerValidationAndPreview();
      persistComposerDraft();
    });
    document.getElementById('composer-ai-prompt').addEventListener('input', persistComposerDraft);
    document.getElementById('composer-ai-tone').addEventListener('change', persistComposerDraft);
    document.getElementById('composer-pillar').addEventListener('change', persistComposerDraft);
    document.getElementById('composer-schedule-dt').addEventListener('change', () => {
      renderComposerValidationAndPreview();
      persistComposerDraft();
    });
    window.addEventListener('beforeunload', persistComposerDraft);
    document.getElementById('btn-ai-generate').addEventListener('click', () => generateComposerWithAi('generate'));
    document.getElementById('btn-ai-improve').addEventListener('click', () => generateComposerWithAi('improve'));
    document.getElementById('composer-file-input').addEventListener('change', (e) => handleMediaUploadFiles(e.target.files, true));
    document.getElementById('btn-composer-pick-media').addEventListener('click', openMediaPickerModal);
    document.getElementById('btn-preview-next-slot').addEventListener('click', async () => {
      const chId = state.composer.selectedChannelIds[0];
      if (!chId) return toast('Pilih minimal 1 akun terlebih dahulu.', 'error');
      try {
        const res = await api(`/api/channels/${encodeURIComponent(chId)}/next-slot`);
        document.getElementById('composer-schedule-dt').value = res.slot.localParts.isoLocal;
        toast(`Slot kosong: ${res.slot.localParts.dateKey} ${res.slot.localParts.timeKey} ${state.tzLabel}`, 'info');
        renderComposerValidationAndPreview();
      } catch (err) {
        toast(err.message, 'error');
      }
    });

    document.getElementById('btn-save-draft').addEventListener('click', () => saveComposer('draft'));
    document.getElementById('btn-save-next-slot').addEventListener('click', () => saveComposer('next_slot'));
    document.getElementById('btn-save-schedule').addEventListener('click', () => saveComposer('schedule'));
    document.getElementById('btn-publish-now').addEventListener('click', () => saveComposer('publish_now'));

    document.getElementById('btn-composer-delete').addEventListener('click', async () => {
      if (!state.composer.editingPostId || !confirm('Hapus postingan ini beserta seluruh targetnya?')) return;
      try {
        await api(`/api/posts/${encodeURIComponent(state.composer.editingPostId)}`, { method: 'DELETE' });
        toast('Postingan dihapus.', 'success');
        document.getElementById('composer-modal').hidden = true;
        await refreshAll();
      } catch (err) {
        toast(err.message, 'error');
      }
    });

    document.getElementById('btn-composer-duplicate').addEventListener('click', async () => {
      if (!state.composer.editingPostId) return;
      try {
        await api(`/api/posts/${encodeURIComponent(state.composer.editingPostId)}/duplicate`, { method: 'POST' });
        toast('Salinan draft berhasil dibuat.', 'success');
        document.getElementById('composer-modal').hidden = true;
        await refreshAll();
      } catch (err) {
        toast(err.message, 'error');
      }
    });

    document.querySelectorAll('[data-close-modal]').forEach((btn) =>
      btn.addEventListener('click', () => {
        hideModal(document.getElementById(btn.getAttribute('data-close-modal')));
      })
    );

    // Close modals on Escape or backdrop click
    document.querySelectorAll('.modal-backdrop').forEach((bd) =>
      bd.addEventListener('click', (e) => {
        if (e.target === bd) hideModal(bd);
      })
    );
    window.addEventListener('keydown', (e) => {
      const modal = [...document.querySelectorAll('.modal-backdrop')].find((m) => !m.hidden);
      if (!modal) return;
      if (e.key === 'Escape') {
        hideModal(modal);
        return;
      }
      if (e.key !== 'Tab') return;
      const focusable = [...modal.querySelectorAll('button, input, select, textarea, [href], [tabindex]:not([tabindex="-1"])')]
        .filter((el) => !el.disabled && el.offsetParent !== null);
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    });
  }

  initTheme();
  hydrateIcons();
  bindEvents();
  refreshAll().then(()=>{
    const result=new URLSearchParams(location.search).get('meta');
    if (!result) return;
    history.replaceState(null,'','/');
    switchView('channels');
    const messages={setup:'Isi kredensial Meta terlebih dahulu.',expired:'Sesi koneksi berakhir. Coba lagi.',cancelled:'Koneksi dibatalkan.',empty:'Tidak ada Halaman atau akun yang tersedia.',denied:'Koneksi gagal. Periksa izin, App ID dan URL pengalihan di Meta.'};
    if(result!=='choose') toast(messages[result] || 'Koneksi gagal.', 'error');
  }).catch((err) => {
    toast(`Gagal memuat data: ${err.message}`, 'error');
  });
})();
