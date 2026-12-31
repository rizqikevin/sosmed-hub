'use strict';

const { randomUUID } = require('node:crypto');
const { sendJson, sendError, jsonParser } = require('../http');
const { utcToLocalParts, parseToUtcIso, nowUtcIso } = require('../../lib/config');
const { runDueTick, findNextAvailableSlot } = require('../../lib/scheduler');
const { makeId } = require('../../lib/db');
const { getPlatform } = require('../../lib/platforms');
const { news } = require('../assistant-news');
const {
  buildWorkspaceSnapshot,
  prepareActions,
  executeActionBundle,
} = require('../assistant-actions');
const { ask, readItems, day, validText } = require('./assistant');
const {
  getTelegramConfig,
  isAuthorizedChat,
  verifyWebhookSecret,
  escapeHtml,
  truncateText,
  sendTelegramMessage,
} = require('../../lib/telegram');

const MAX_QUEUE_LOOKUP = 50;
const MAX_HISTORY_PROMPT = 12;
const MAX_HISTORY_STORED = 20;
const UPDATE_RETENTION_MS = 7 * 86400000;
const PROPOSAL_TTL_MS = 86400000;

function ensureTables(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS assistant_plans (
    id TEXT PRIMARY KEY, owner TEXT NOT NULL, channel TEXT NOT NULL,
    items TEXT NOT NULL, confirmed INTEGER DEFAULT 0, expires INTEGER NOT NULL, post_ids TEXT
  )`);
  const planCols = db.prepare('PRAGMA table_info(assistant_plans)').all().map((c) => c.name);
  if (!planCols.includes('post_ids')) {
    db.exec('ALTER TABLE assistant_plans ADD COLUMN post_ids TEXT');
  }
  db.exec(`CREATE TABLE IF NOT EXISTS assistant_actions (
    id TEXT PRIMARY KEY, owner TEXT NOT NULL, actions_json TEXT NOT NULL,
    risk_level TEXT NOT NULL, summary TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending',
    result_json TEXT, expires INTEGER NOT NULL, created_at INTEGER NOT NULL
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS telegram_updates (
    update_id INTEGER PRIMARY KEY,
    chat_id TEXT NOT NULL,
    created_at INTEGER NOT NULL
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS telegram_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    chat_id TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
    content TEXT NOT NULL,
    created_at INTEGER NOT NULL
  )`);
  db.exec('CREATE INDEX IF NOT EXISTS idx_tg_history_chat_id ON telegram_history(chat_id, id)');
}

function redactSecrets(text, secrets = []) {
  let out = String(text ?? '');
  for (const s of secrets) {
    const clean = String(s || '').trim();
    if (clean && clean.length >= 6) {
      out = out.split(clean).join('[REDACTED]');
    }
  }
  return out;
}

function parseCommand(text) {
  const raw = String(text || '').trim();
  if (!raw.startsWith('/')) return { command: null, args: raw };
  const match = raw.match(/^\/([a-z0-9_]+)(?:@[a-z0-9_]+)?(?:\s+([\s\S]*))?$/i);
  if (!match) return { command: null, args: raw };
  return { command: match[1].toLowerCase(), args: (match[2] || '').trim() };
}

function ownerForChat(chatId) {
  return `tg:${String(chatId)}`;
}

function listQueueRows(db, limit = 10) {
  return db
    .prepare(
      `SELECT pt.id, pt.post_id, pt.status, pt.scheduled_at, pt.updated_at,
              p.title, c.name AS channel_name, c.platform
       FROM post_targets pt
       JOIN posts p ON p.id = pt.post_id
       JOIN channels c ON c.id = pt.channel_id
       WHERE pt.status IN ('scheduled', 'draft', 'failed')
       ORDER BY COALESCE(pt.scheduled_at, pt.updated_at) ASC, pt.id ASC
       LIMIT ?`
    )
    .all(limit);
}

function resolveTargetArg(db, rawArg) {
  const arg = String(rawArg || '').trim();
  if (!arg) return { ok: false, reason: 'Argumen ID atau nomor antrean wajib diisi.' };

  if (/^\d+$/.test(arg)) {
    const idx = Number(arg);
    const rows = listQueueRows(db, MAX_QUEUE_LOOKUP);
    if (idx < 1 || idx > rows.length) {
      return {
        ok: false,
        reason: rows.length
          ? `Nomor antrean ${idx} tidak ada (tersedia 1–${rows.length}). Cek lewat <code>/antrean</code>.`
          : 'Antrean kosong. Tidak ada target yang bisa dipilih.',
      };
    }
    return { ok: true, target: rows[idx - 1] };
  }

  if (!/^[a-zA-Z0-9_-]{4,120}$/.test(arg)) {
    return { ok: false, reason: `Format ID tidak valid: <code>${escapeHtml(arg)}</code>. Gunakan ID dari <code>/antrean</code> atau nomor urut.` };
  }

  const baseSql = `
    SELECT pt.id, pt.post_id, pt.status, pt.scheduled_at, pt.updated_at,
           p.title, c.name AS channel_name, c.platform
    FROM post_targets pt
    JOIN posts p ON p.id = pt.post_id
    JOIN channels c ON c.id = pt.channel_id`;

  const exact = db.prepare(`${baseSql} WHERE pt.id = ?`).get(arg);
  if (exact) return { ok: true, target: exact };

  const matches = db.prepare(`${baseSql} WHERE pt.id LIKE ? ORDER BY pt.id ASC LIMIT 5`).all(`${arg}%`);
  if (matches.length === 1) return { ok: true, target: matches[0] };
  if (matches.length > 1) {
    return { ok: false, reason: `Prefix ID <code>${escapeHtml(arg)}</code> ambigu (${matches.length} target cocok). Gunakan ID lengkap dari <code>/antrean</code>.` };
  }
  return { ok: false, reason: `Target dengan ID <code>${escapeHtml(arg)}</code> tidak ditemukan.` };
}

function getLatestPendingProposal(db, owner, nowMs = Date.now()) {
  const action = db
    .prepare(
      `SELECT * FROM assistant_actions
       WHERE owner = ? AND status = 'pending' AND expires > ?
       ORDER BY created_at DESC, expires DESC LIMIT 1`
    )
    .get(owner, nowMs);
  const plan = db
    .prepare(
      `SELECT * FROM assistant_plans
       WHERE owner = ? AND confirmed = 0 AND expires > ?
       ORDER BY expires DESC LIMIT 1`
    )
    .get(owner, nowMs);
  if (!action && !plan) return null;
  if (action && !plan) return { kind: 'action', row: action };
  if (!action && plan) return { kind: 'plan', row: plan };
  return action.expires >= plan.expires ? { kind: 'action', row: action } : { kind: 'plan', row: plan };
}

function buildStatusSummary(db, config, owner) {
  const counts = db
    .prepare('SELECT status, COUNT(*) AS cnt FROM post_targets GROUP BY status')
    .all();
  const byStatus = Object.fromEntries(counts.map((r) => [r.status, r.cnt]));
  const activeChannels = db.prepare('SELECT COUNT(*) AS cnt FROM channels WHERE active = 1').get()?.cnt || 0;
  const lines = [
    '<b>[SosmedHub] Status</b>',
    `Mode: ${config.livePublishEnabled ? 'LIVE GUARD AKTIF' : 'SAFE DRY-RUN'}`,
    `Zona waktu: ${escapeHtml(config.tzLabel)}`,
    `Channel aktif: ${activeChannels}`,
    `Draft: ${byStatus.draft || 0} | Terjadwal: ${byStatus.scheduled || 0} | Terbit: ${byStatus.published || 0} | Gagal: ${byStatus.failed || 0}`,
  ];
  const pending = owner ? getLatestPendingProposal(db, owner) : null;
  if (pending) {
    lines.push(
      pending.kind === 'action'
        ? `Konfirmasi tertunda: ${escapeHtml(pending.row.summary)} (<code>${pending.row.risk_level === 'high' ? '/ya konfirmasi' : '/ya'}</code> / <code>/tidak</code>)`
        : 'Konfirmasi tertunda: Rencana konten 7 hari (<code>/ya</code> / <code>/tidak</code>)'
    );
  }
  return lines.join('\n');
}

function buildQueueSummary(db, config, limit = 10) {
  const rows = listQueueRows(db, limit);
  if (!rows.length) {
    return '<b>[SosmedHub] Antrean</b>\nTidak ada item draft, terjadwal, atau gagal saat ini.';
  }
  const lines = rows.map((r, i) => {
    const lp = r.scheduled_at ? utcToLocalParts(r.scheduled_at, config.tzOffsetMinutes) : null;
    const when = lp ? `${lp.dateKey} ${lp.timeKey} ${config.tzLabel}` : 'tanpa jadwal';
    return `${i + 1}. [${escapeHtml(r.status)}] <b>${escapeHtml(truncateText(r.title || r.post_id, 80))}</b> — ${escapeHtml(r.channel_name)} (${when})\n   ID: <code>${escapeHtml(r.id)}</code>`;
  });
  return `<b>[SosmedHub] Antrean (${rows.length})</b>\n${lines.join('\n')}`;
}

async function handleResearchCommand(fetchImpl, topic) {
  const query = String(topic || '').trim();
  if (!query) {
    return 'Format: <code>/riset &lt;topik konten&gt;</code>\nContoh: <code>/riset tips optimasi laptop bekas</code>';
  }
  const articles = await news(fetchImpl, query);
  if (!articles || !articles.length) {
    return `<b>[SosmedHub] Riset: ${escapeHtml(query)}</b>\nBelum ditemukan referensi berita RSS terbaru untuk topik ini.`;
  }
  const lines = articles.slice(0, 6).map((a, i) => {
    const title = escapeHtml(a.title || a.url || 'Artikel');
    const url = a.url ? `\n   ${escapeHtml(a.url)}` : '';
    return `${i + 1}. ${title}${url}`;
  });
  return `<b>[SosmedHub] Riset: ${escapeHtml(query)}</b>\n${lines.join('\n')}`;
}

function handleScheduleCommand(db, config, args) {
  const parts = String(args || '').split('|').map((s) => s.trim());
  if (parts.length < 2 || !parts[0]) {
    return [
      'Format:',
      '<code>/jadwal Judul | 2026-12-31 19:00 | Caption konten</code>',
      'atau pakai slot otomatis:',
      '<code>/jadwal Judul | next | Caption konten</code>',
    ].join('\n');
  }
  const [title, whenRaw, ...captionParts] = parts;
  const caption = captionParts.join(' | ').trim() || title;
  const channel = db
    .prepare('SELECT id, name, platform FROM channels WHERE active = 1 ORDER BY sort_order, id LIMIT 1')
    .get();
  if (!channel) {
    return 'Tidak ada channel aktif di SosmedHub. Tambahkan channel terlebih dahulu.';
  }

  let scheduledAt = null;
  let scheduledLabel = '';
  if (whenRaw.toLowerCase() === 'next') {
    const slot = findNextAvailableSlot(db, channel.id, config.tzOffsetMinutes, nowUtcIso());
    if (!slot) {
      return `Channel <b>${escapeHtml(channel.name)}</b> belum punya slot tersedia. Gunakan tanggal eksplisit <code>YYYY-MM-DD HH:mm</code>.`;
    }
    scheduledAt = slot.utcIso;
    scheduledLabel = `${slot.localParts.dateKey} ${slot.localParts.timeKey} ${config.tzLabel}`;
  } else {
    scheduledAt = parseToUtcIso(whenRaw, config.tzOffsetMinutes);
    if (!scheduledAt) {
      return `Format waktu tidak valid: <code>${escapeHtml(whenRaw)}</code>.\nGunakan <code>YYYY-MM-DD HH:mm</code> atau <code>next</code>.`;
    }
    const lp = utcToLocalParts(scheduledAt, config.tzOffsetMinutes);
    scheduledLabel = `${lp.dateKey} ${lp.timeKey} ${config.tzLabel}`;
  }

  const nowIso = nowUtcIso();
  const postId = makeId('post');
  const targetId = makeId('tgt');
  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare(
      'INSERT INTO posts (id, title, global_caption, created_at, updated_at) VALUES (?, ?, ?, ?, ?)'
    ).run(postId, title.slice(0, 180), caption.slice(0, 10000), nowIso, nowIso);
    const idempotencyKey = `${postId}:${channel.id}`;
    db.prepare(
      `INSERT INTO post_targets (id, post_id, channel_id, status, scheduled_at, idempotency_key, created_at, updated_at)
       VALUES (?, ?, ?, 'scheduled', ?, ?, ?, ?)`
    ).run(targetId, postId, channel.id, scheduledAt, idempotencyKey, nowIso, nowIso);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  return [
    '<b>[SosmedHub] Jadwal Dibuat</b>',
    `Judul: ${escapeHtml(title.slice(0, 180))}`,
    `Channel: ${escapeHtml(channel.name)} (${escapeHtml(channel.platform)})`,
    `Waktu: ${escapeHtml(scheduledLabel)}`,
    `ID: <code>${escapeHtml(targetId)}</code>`,
    `Mode: ${config.livePublishEnabled ? 'LIVE GUARD AKTIF' : 'SAFE DRY-RUN'}`,
  ].join('\n');
}

function handleUnscheduleCommand(db, args) {
  if (!String(args || '').trim()) {
    return 'Format: <code>/batal &lt;id atau nomor antrean&gt;</code>\nContoh: <code>/batal 1</code> atau cek ID lewat <code>/antrean</code>.';
  }
  const resolved = resolveTargetArg(db, args);
  if (!resolved.ok) return resolved.reason;

  const tgt = resolved.target;
  if (tgt.status === 'published' || tgt.status === 'publishing') {
    return `Target <b>${escapeHtml(tgt.title || tgt.id)}</b> sudah berstatus <code>${escapeHtml(tgt.status)}</code> dan tidak bisa dibatalkan.`;
  }
  if (tgt.status === 'draft') {
    return `Target <b>${escapeHtml(tgt.title || tgt.id)}</b> (<code>${escapeHtml(tgt.id)}</code>) sudah berstatus draft.`;
  }

  const nowIso = nowUtcIso();
  const res = db
    .prepare(
      `UPDATE post_targets
       SET status = 'draft', scheduled_at = NULL, last_error = '', updated_at = ?
       WHERE id = ? AND status NOT IN ('published', 'publishing')`
    )
    .run(nowIso, tgt.id);

  if (!res.changes) {
    return `Target <code>${escapeHtml(tgt.id)}</code> tidak lagi bisa dibatalkan (status berubah).`;
  }
  return [
    '<b>[SosmedHub] Jadwal Dibatalkan</b>',
    `Judul: ${escapeHtml(tgt.title || tgt.post_id)}`,
    `Channel: ${escapeHtml(tgt.channel_name)}`,
    `Status: ${escapeHtml(tgt.status)} → draft`,
    `ID: <code>${escapeHtml(tgt.id)}</code>`,
  ].join('\n');
}

function formatActionProposal(proposal) {
  if (!proposal) return '';
  if (proposal.status === 'blocked') {
    return `\n\n<b>Aksi diblokir:</b> ${escapeHtml(proposal.summary || 'Tidak dapat dijalankan.')}`;
  }
  const lines = [
    '',
    `<b>[Perlu Konfirmasi — Risiko: ${escapeHtml(String(proposal.risk || 'low').toUpperCase())}]</b>`,
    escapeHtml(proposal.summary || 'Aksi siap dikonfirmasi'),
  ];
  for (const p of (proposal.previews || []).slice(0, 5)) {
    if (p.blockedReason) {
      lines.push(`• Diblokir: ${escapeHtml(p.blockedReason)}`);
      continue;
    }
    if (p.title) lines.push(`• <b>${escapeHtml(p.title)}</b>`);
    for (const item of (p.items || []).slice(0, 5)) {
      const detail = item.detail ? ` (${escapeHtml(item.detail)})` : '';
      lines.push(`  - ${escapeHtml(truncateText(item.label || '', 100))}${detail}`);
    }
    for (const w of (p.warnings || []).slice(0, 3)) {
      lines.push(`  ⚠ ${escapeHtml(truncateText(w, 160))}`);
    }
  }
  if (proposal.risk === 'high') {
    lines.push('Ketik <code>/ya konfirmasi</code> untuk menjalankan, atau <code>/tidak</code> untuk membatalkan.');
  } else {
    lines.push('Ketik <code>/ya</code> untuk menjalankan, atau <code>/tidak</code> untuk membatalkan.');
  }
  return lines.join('\n');
}

function handleDeleteCommand(db, config, env, owner, args) {
  if (!String(args || '').trim()) {
    return 'Format: <code>/hapus &lt;id atau nomor antrean&gt;</code>\nPenghapusan bersifat permanen dan wajib konfirmasi 2 langkah.';
  }
  const resolved = resolveTargetArg(db, args);
  if (!resolved.ok) return resolved.reason;

  const proposal = prepareActions(db, config, env, owner, [
    { type: 'delete_target', targetIds: [resolved.target.id] },
  ]);
  if (!proposal) return 'Gagal menyiapkan konfirmasi penghapusan target.';
  return `<b>[SosmedHub] Konfirmasi Hapus Target</b>${formatActionProposal(proposal)}`;
}

function loadHistory(db, chatId) {
  const rows = db
    .prepare(
      `SELECT role, content FROM telegram_history
       WHERE chat_id = ?
       ORDER BY id DESC LIMIT ?`
    )
    .all(String(chatId), MAX_HISTORY_PROMPT);
  return rows.reverse();
}

function appendHistory(db, chatId, userContent, assistantContent) {
  const cid = String(chatId);
  const now = Date.now();
  db.exec('BEGIN IMMEDIATE');
  try {
    const ins = db.prepare(
      'INSERT INTO telegram_history (chat_id, role, content, created_at) VALUES (?, ?, ?, ?)'
    );
    ins.run(cid, 'user', truncateText(userContent, 3500), now);
    ins.run(cid, 'assistant', truncateText(assistantContent, 3500), now);
    db.prepare(
      `DELETE FROM telegram_history
       WHERE chat_id = ? AND id NOT IN (
         SELECT id FROM telegram_history WHERE chat_id = ? ORDER BY id DESC LIMIT ?
       )`
    ).run(cid, cid, MAX_HISTORY_STORED);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

async function handleAiCommand(db, config, env, fetchImpl, chatId, owner, prompt, secrets) {
  const text = String(prompt || '').trim();
  if (!text) {
    return 'Format: <code>/ai &lt;pesan atau instruksi&gt;</code>\nKamu juga bisa langsung mengirim pesan teks biasa tanpa slash.';
  }
  if (!validText(text, 4000)) {
    return 'Pesan terlalu panjang (maksimal 4000 karakter) atau tidak valid.';
  }
  const { ai } = config;
  if (!ai?.apiKey || !ai?.model || !ai?.baseUrl) {
    return `Assistant AI belum dikonfigurasi (isi <code>AI_API_KEY</code>/<code>OPENAI_API_KEY</code>, <code>AI_MODEL</code>, <code>AI_BASE_URL</code> di <code>.env</code>).\n\n${helpMessage()}`;
  }

  const active = db.prepare('SELECT id, platform FROM channels WHERE active=1 ORDER BY sort_order,id').all();
  const previous = db
    .prepare(
      `SELECT * FROM assistant_plans
       WHERE owner = ? AND confirmed = 0 AND expires > ?
       ORDER BY expires DESC LIMIT 1`
    )
    .get(owner, Date.now());
  const prior = active.find((c) => c.id === previous?.channel);
  const history = loadHistory(db, chatId);
  const workspace = buildWorkspaceSnapshot(db, config, env);
  const input = {
    message: text,
    history,
    workspace,
    ...(previous && prior ? { plan: { platform: prior.platform, items: JSON.parse(previous.items) } } : {}),
  };
  const platforms = Object.fromEntries(active.map((c) => [c.platform, getPlatform(c.platform).captionLimit]));

  let askResult;
  try {
    askResult = await ask(
      fetchImpl || fetch,
      ai,
      input,
      platforms,
      day(Date.now() + config.tzOffsetMinutes * 60000)
    );
  } catch {
    return 'Respons AI atau sumber web tidak valid. Coba lagi atau periksa konfigurasi provider AI.';
  }

  const safeReply = redactSecrets(askResult.reply, secrets);
  const actionProposal = askResult.actions?.length
    ? prepareActions(db, config, env, owner, askResult.actions)
    : null;

  let planNotice = '';
  if (askResult.items != null) {
    const channel = askResult.platform
      ? active.find((c) => c.platform === askResult.platform)
      : prior || active[0];
    if (!channel) {
      planNotice = '\n\nChannel aktif untuk menyimpan rencana konten tidak tersedia.';
    } else {
      try {
        const items = readItems(askResult.items, channel.platform);
        const planId = randomUUID();
        const nowMs = Date.now();
        db.exec('BEGIN IMMEDIATE');
        try {
          db.prepare('DELETE FROM assistant_plans WHERE expires <= ?').run(nowMs);
          db.prepare('DELETE FROM assistant_plans WHERE owner = ? AND confirmed = 0').run(owner);
          db.prepare('INSERT INTO assistant_plans(id,owner,channel,items,expires) VALUES(?,?,?,?,?)').run(
            planId,
            owner,
            channel.id,
            JSON.stringify(items),
            nowMs + PROPOSAL_TTL_MS
          );
          db.exec('COMMIT');
        } catch (err) {
          db.exec('ROLLBACK');
          throw err;
        }
        const previewLines = items.map(
          (item, i) => `${i + 1}. ${escapeHtml(item.date)} — ${escapeHtml(truncateText(item.title, 70))}`
        );
        planNotice = [
          '',
          `<b>[Rencana 7 Hari Siap Disimpan (${escapeHtml(channel.platform)})]</b>`,
          ...previewLines,
          'Ketik <code>/ya</code> untuk simpan sebagai 7 draft, atau <code>/tidak</code> untuk membatalkan.',
        ].join('\n');
      } catch {
        planNotice = '\n\nRencana 7 hari yang dihasilkan AI tidak lolos validasi platform.';
      }
    }
  }

  appendHistory(db, chatId, redactSecrets(text, secrets), safeReply);

  const sourceBlock = askResult.sources?.length
    ? `\n\n<b>Sumber:</b>\n${askResult.sources
        .slice(0, 4)
        .map((s) => `• ${escapeHtml(truncateText(s.title || s.url, 80))}\n  ${escapeHtml(s.url)}`)
        .join('\n')}`
    : '';

  const bodyBudget = 2200;
  return [
    escapeHtml(truncateText(safeReply, bodyBudget)),
    sourceBlock,
    planNotice,
    formatActionProposal(actionProposal),
  ].join('');
}

async function handleConfirmCommand(db, config, env, fetchImpl, owner, args) {
  const acknowledged = /^(konfirmasi|confirm)$/i.test(String(args || '').trim());
  const pending = getLatestPendingProposal(db, owner);
  if (!pending) {
    return 'Tidak ada aksi atau rencana yang menunggu konfirmasi saat ini.';
  }

  if (pending.kind === 'action') {
    let row;
    db.exec('BEGIN IMMEDIATE');
    try {
      row = db
        .prepare('SELECT * FROM assistant_actions WHERE id = ? AND owner = ?')
        .get(pending.row.id, owner);
      if (!row || (row.status === 'pending' && row.expires <= Date.now())) {
        db.exec('ROLLBACK');
        return 'Aksi tidak ditemukan atau sudah kedaluwarsa.';
      }
      if (row.status !== 'pending') {
        db.exec('ROLLBACK');
        return `Aksi sudah berstatus <code>${escapeHtml(row.status)}</code>.`;
      }
      if (row.risk_level === 'high' && !acknowledged) {
        db.exec('ROLLBACK');
        return [
          '<b>[SosmedHub] Konfirmasi Risiko Tinggi Diperlukan</b>',
          `Aksi: ${escapeHtml(row.summary)}`,
          'Ketik <code>/ya konfirmasi</code> untuk menyetujui, atau <code>/tidak</code> untuk membatalkan.',
        ].join('\n');
      }
      const claimed = db
        .prepare(
          "UPDATE assistant_actions SET status='executing' WHERE id=? AND owner=? AND status='pending' AND expires>?"
        )
        .run(row.id, owner, Date.now());
      if (!claimed.changes) {
        db.exec('ROLLBACK');
        return 'Aksi tidak lagi tersedia untuk dijalankan.';
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    let outcome;
    try {
      outcome = await executeActionBundle(db, config, env, fetchImpl || fetch, row);
    } catch (err) {
      outcome = {
        status: 'failed',
        summary: String(err?.message || 'Gagal menjalankan aksi.'),
        results: [],
      };
    }
    db.prepare('UPDATE assistant_actions SET status=?, result_json=? WHERE id=?').run(
      outcome.status,
      JSON.stringify(outcome),
      row.id
    );

    const lines = [
      `<b>[SosmedHub] Hasil Aksi (${escapeHtml(outcome.status.toUpperCase())})</b>`,
      escapeHtml(outcome.summary || 'Selesai'),
    ];
    for (const r of (outcome.results || []).slice(0, 6)) {
      lines.push(`• ${escapeHtml(r.message || r.type || '')}`);
    }
    return lines.join('\n');
  }

  // Confirm 7-day plan
  let count = 0;
  let channelPlatform = '';
  db.exec('BEGIN IMMEDIATE');
  try {
    const plan = db
      .prepare('SELECT * FROM assistant_plans WHERE id = ? AND owner = ? AND expires > ?')
      .get(pending.row.id, owner, Date.now());
    if (!plan) {
      db.exec('ROLLBACK');
      return 'Rencana tidak ditemukan atau sudah kedaluwarsa.';
    }
    if (plan.confirmed) {
      db.exec('ROLLBACK');
      return 'Rencana ini sudah dikonfirmasi sebelumnya.';
    }
    const channel = db
      .prepare('SELECT id, platform FROM channels WHERE id = ? AND active = 1')
      .get(plan.channel);
    if (!channel) {
      db.exec('ROLLBACK');
      return 'Channel untuk rencana ini sudah tidak aktif.';
    }
    channelPlatform = channel.platform;
    const nowIso = nowUtcIso();
    const insPost = db.prepare(
      'INSERT INTO posts(id,title,global_caption,source_ref,created_at,updated_at) VALUES(?,?,?,?,?,?)'
    );
    const insTarget = db.prepare(
      `INSERT INTO post_targets(id,post_id,channel_id,status,scheduled_at,idempotency_key,publish_mode,created_at,updated_at)
       VALUES(?,?,?,'draft',NULL,?,'dry_run',?,?)`
    );
    const items = readItems(JSON.parse(plan.items), channel.platform);
    const createdPostIds = [];
    for (const item of items) {
      const postId = makeId('post');
      createdPostIds.push(postId);
      insPost.run(postId, item.title, item.caption, `assistant:${item.date}`, nowIso, nowIso);
      insTarget.run(makeId('target'), postId, channel.id, makeId('idem'), nowIso, nowIso);
    }
    db.prepare('UPDATE assistant_plans SET confirmed=1, post_ids=? WHERE id=?').run(
      JSON.stringify(createdPostIds),
      plan.id
    );
    count = createdPostIds.length;
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  return `<b>[SosmedHub] Rencana Disimpan</b>\n${count} draft berhasil dibuat untuk channel ${escapeHtml(channelPlatform)}. Cek lewat <code>/antrean</code>.`;
}

function handleCancelCommand(db, owner) {
  const pending = getLatestPendingProposal(db, owner);
  if (!pending) {
    return 'Tidak ada aksi atau rencana yang sedang menunggu konfirmasi.';
  }
  if (pending.kind === 'action') {
    const res = db
      .prepare("UPDATE assistant_actions SET status='cancelled' WHERE id=? AND owner=? AND status='pending'")
      .run(pending.row.id, owner);
    if (!res.changes) return 'Aksi sudah tidak lagi berstatus menunggu konfirmasi.';
    return `<b>[SosmedHub] Konfirmasi Dibatalkan</b>\nAksi: ${escapeHtml(pending.row.summary)}`;
  }
  const res = db
    .prepare('DELETE FROM assistant_plans WHERE id=? AND owner=? AND confirmed=0')
    .run(pending.row.id, owner);
  if (!res.changes) return 'Rencana sudah tidak lagi tersedia untuk dibatalkan.';
  return '<b>[SosmedHub] Rencana Dibatalkan</b>\nProposal rencana 7 hari dibuang.';
}

function helpMessage() {
  return [
    '<b>[SosmedHub] Perintah Bot Telegram</b>',
    '<code>/status</code> — Ringkasan mode, channel, dan jumlah antrean',
    '<code>/antrean</code> — Lihat daftar draft, jadwal, gagal, beserta ID',
    '<code>/jadwal Judul | YYYY-MM-DD HH:mm | Caption</code> — Tambah jadwal baru (bisa pakai <code>next</code>)',
    '<code>/batal &lt;id|nomor&gt;</code> — Batalkan jadwal dan kembalikan ke draft',
    '<code>/hapus &lt;id|nomor&gt;</code> — Hapus target (wajib konfirmasi 2 langkah)',
    '<code>/riset &lt;topik&gt;</code> — Riset referensi berita/tren terbaru',
    '<code>/run</code> — Jalankan scheduler tick untuk jadwal yang sudah jatuh tempo',
    '<code>/ai &lt;pesan&gt;</code> — Tanya atau minta rencana/aksi lewat Assistant AI (teks biasa juga masuk ke AI)',
    '<code>/ya</code> / <code>/ya konfirmasi</code> — Setujui rencana atau aksi tertunda (aksi risiko tinggi wajib <code>konfirmasi</code>)',
    '<code>/tidak</code> — Batalkan rencana atau aksi tertunda',
    '<code>/reset</code> — Hapus riwayat percakapan AI Telegram',
    '<code>/help</code> — Tampilkan panduan ini',
  ].join('\n');
}

module.exports = function registerTelegram(router, { db, config, env = process.env, fetchImpl }) {
  ensureTables(db);
  const parser = jsonParser('128kb');

  // Status endpoint (authenticated via standard app auth)
  router.get('/api/telegram/status', (_req, res) => {
    const tg = getTelegramConfig(env);
    return sendJson(res, 200, {
      enabled: tg.enabled,
      hasToken: Boolean(tg.token),
      hasChatId: Boolean(tg.chatId),
      hasWebhookSecret: Boolean(tg.webhookSecret),
      allowedUsersCount: tg.allowedUserIds.length,
    });
  });

  // Test notification endpoint (authenticated via standard app auth)
  router.post('/api/telegram/test', parser, async (req, res) => {
    const tg = getTelegramConfig(env);
    if (!tg.enabled) {
      return sendError(res, 400, 'Telegram belum aktif. Isi TELEGRAM_BOT_TOKEN dan TELEGRAM_CHAT_ID di .env.');
    }
    const text = req.body?.text
      ? escapeHtml(String(req.body.text).slice(0, 500))
      : '<b>[SosmedHub]</b> Tes koneksi bot Telegram berhasil.';
    const result = await sendTelegramMessage(fetchImpl, tg, { text });
    if (!result.ok) {
      return sendError(res, 502, `Gagal mengirim pesan Telegram: ${result.error || result.reason || 'error tidak diketahui'}`);
    }
    return sendJson(res, 200, { ok: true, messageId: result.messageId });
  });

  // Telegram Bot Webhook endpoint (verified by X-Telegram-Bot-Api-Secret-Token)
  router.post('/api/telegram/webhook', parser, async (req, res) => {
    const tg = getTelegramConfig(env);
    if (!tg.webhookSecret) {
      return sendError(res, 503, 'TELEGRAM_WEBHOOK_SECRET belum dikonfigurasi.');
    }
    const secret = req.headers['x-telegram-bot-api-secret-token'];
    if (!verifyWebhookSecret(tg, secret)) {
      return sendError(res, 401, 'Secret token webhook Telegram tidak valid.');
    }

    const message = req.body?.message || req.body?.edited_message;
    if (!message || !message.chat || typeof message.text !== 'string' || !message.text.trim()) {
      return sendJson(res, 200, { ok: true, ignored: true });
    }
    const chatId = message.chat.id;
    const userId = message.from?.id;
    if (!isAuthorizedChat(tg, { chatId, userId })) {
      return sendError(res, 403, 'Chat atau user Telegram tidak diizinkan.');
    }

    // Deduplicate retried webhook deliveries strictly after authentication/authorization
    const updateId = req.body?.update_id;
    if (Number.isInteger(updateId)) {
      const nowMs = Date.now();
      db.prepare('DELETE FROM telegram_updates WHERE created_at <= ?').run(nowMs - UPDATE_RETENTION_MS);
      const inserted = db
        .prepare('INSERT OR IGNORE INTO telegram_updates (update_id, chat_id, created_at) VALUES (?, ?, ?)')
        .run(updateId, String(chatId), nowMs);
      if (!inserted.changes) {
        return sendJson(res, 200, { ok: true, duplicate: true });
      }
    }

    const owner = ownerForChat(chatId);
    const secrets = [tg.token, tg.webhookSecret, config.ai?.apiKey];
    const { command, args } = parseCommand(message.text);
    let reply;
    let resolvedCommand = command || 'ai';

    try {
      switch (command) {
        case 'start':
        case 'help':
          reply = helpMessage();
          break;
        case 'status':
          reply = buildStatusSummary(db, config, owner);
          break;
        case 'antrean':
        case 'queue':
          reply = buildQueueSummary(db, config);
          break;
        case 'riset':
        case 'research':
          reply = await handleResearchCommand(fetchImpl, args);
          break;
        case 'jadwal':
        case 'schedule':
          reply = handleScheduleCommand(db, config, args);
          break;
        case 'batal':
        case 'unschedule':
          reply = handleUnscheduleCommand(db, args);
          break;
        case 'hapus':
        case 'delete':
          reply = handleDeleteCommand(db, config, env, owner, args);
          break;
        case 'ya':
        case 'confirm':
          reply = await handleConfirmCommand(db, config, env, fetchImpl, owner, args);
          break;
        case 'tidak':
        case 'cancel':
          reply = handleCancelCommand(db, owner);
          break;
        case 'reset':
          db.prepare('DELETE FROM telegram_history WHERE chat_id = ?').run(String(chatId));
          reply = '<b>[SosmedHub] Riwayat Direset</b>\nRiwayat percakapan Assistant AI Telegram sudah dihapus.';
          break;
        case 'ai':
          reply = await handleAiCommand(db, config, env, fetchImpl, chatId, owner, args, secrets);
          break;
        case 'run': {
          const results = await runDueTick(db, config, { env, fetchImpl });
          reply = results.length
            ? `<b>[SosmedHub] Scheduler Tick</b>\nDiproses: ${results.length} item (${results.filter((r) => r.ok).length} berhasil, ${results.filter((r) => !r.ok).length} gagal).`
            : '<b>[SosmedHub] Scheduler Tick</b>\nTidak ada jadwal yang jatuh tempo saat ini.';
          break;
        }
        case null:
          reply = await handleAiCommand(db, config, env, fetchImpl, chatId, owner, args, secrets);
          break;
        default:
          resolvedCommand = command;
          reply = `Perintah <code>/${escapeHtml(command)}</code> tidak dikenal.\n\n${helpMessage()}`;
      }
    } catch (err) {
      reply = `<b>[SosmedHub] Error</b>\n${escapeHtml(redactSecrets(err?.message || 'Terjadi kesalahan saat memproses perintah.', secrets))}`;
    }

    reply = redactSecrets(reply, secrets);

    if (tg.enabled) {
      await sendTelegramMessage(fetchImpl, tg, { chatId, text: reply });
    }
    return sendJson(res, 200, { ok: true, command: resolvedCommand, reply });
  });
};
