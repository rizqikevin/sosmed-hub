'use strict';

const { randomUUID } = require('node:crypto');
const { makeId } = require('../lib/db');
const { nowUtcIso, utcToLocalParts, parseToUtcIso, localToUtcDate } = require('../lib/config');
const { getPlatform, validateForPlatform } = require('../lib/platforms');
const { resolveEffectiveMode } = require('../lib/publishers');
const { validateWebhookUrl } = require('../lib/publishers/webhook');
const { findNextAvailableSlot, processTarget, runDueTick } = require('../lib/scheduler');
const { scanReadyBundles, readSafeBundle } = require('../lib/importer');
const { deleteMediaAsset } = require('../lib/media');
const { buildAnalytics, loadDemoDrafts } = require('./workspace');

const DAY_NAMES = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];
const MAX_ACTIONS_PER_TURN = 10;
const MAX_BATCH_ITEMS = 25;
const RISK_ORDER = { low: 0, medium: 1, high: 2 };

const cleanText = (value, max = 500) => {
  if (typeof value !== 'string') return '';
  return value.replace(/\0/g, '').trim().slice(0, max);
};

const nonNegInt = (v) => Math.max(0, Math.floor(Number(v) || 0));

const uniqueStrings = (arr, limit = MAX_BATCH_ITEMS) => {
  if (!Array.isArray(arr)) return [];
  return [...new Set(arr.map((v) => cleanText(String(v ?? ''), 120)).filter(Boolean))].slice(0, limit);
};

function elevateRisk(current, next) {
  return RISK_ORDER[next] > RISK_ORDER[current] ? next : current;
}

function formatLocalLabel(utcIso, tzOffsetMinutes, tzLabel = 'WIB') {
  const lp = utcToLocalParts(utcIso, tzOffsetMinutes);
  if (!lp) return utcIso || '-';
  return `${DAY_NAMES[lp.dow]}, ${lp.dateKey} ${lp.timeKey} ${tzLabel}`;
}

function redactForPrompt(value) {
  if (typeof value !== 'string') return '';
  return value
    .replace(/https?:\/\/\S+|\S+@\S+|@[\w.]+|\+?\d[\d ().-]{7,}\d|(?:bearer|password|token|api[_ ]?key)\s*[:=]?\s*\S+/gi, '[disamarkan]')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Find next available slot while also avoiding virtual buckets already reserved in the same preview batch.
 */
function findNextSlotAvoiding(db, channelId, tzOffsetMinutes, afterIso, extraOccupiedBuckets, horizonDays = 90) {
  const rules = db
    .prepare('SELECT day_of_week, time_hhmm FROM slot_rules WHERE channel_id = ? AND enabled = 1 ORDER BY day_of_week, time_hhmm')
    .all(channelId);
  if (!rules.length) return null;

  const occupiedRows = db
    .prepare(
      `SELECT scheduled_at FROM post_targets
       WHERE channel_id = ? AND scheduled_at IS NOT NULL AND status IN ('scheduled', 'publishing', 'published')`
    )
    .all(channelId);
  const occupied = new Set(extraOccupiedBuckets || []);
  for (const r of occupiedRows) {
    const lp = utcToLocalParts(r.scheduled_at, tzOffsetMinutes);
    if (lp) occupied.add(`${channelId}|${lp.minuteBucket}`);
  }

  const afterDate = new Date(afterIso);
  const afterMs = Number.isNaN(afterDate.getTime()) ? Date.now() : afterDate.getTime();
  const baseLocal = utcToLocalParts(new Date(afterMs), tzOffsetMinutes);

  for (let offset = 0; offset <= horizonDays; offset++) {
    const dayUtcNoon = localToUtcDate(baseLocal.year, baseLocal.month, baseLocal.day + offset, 12, 0, tzOffsetMinutes);
    const dayParts = utcToLocalParts(dayUtcNoon, tzOffsetMinutes);
    const dayRules = rules
      .filter((r) => r.day_of_week === dayParts.dow)
      .sort((a, b) => a.time_hhmm.localeCompare(b.time_hhmm));
    for (const rule of dayRules) {
      const m = String(rule.time_hhmm).match(/^(\d{2}):(\d{2})$/);
      if (!m) continue;
      const candidate = localToUtcDate(dayParts.year, dayParts.month, dayParts.day, Number(m[1]), Number(m[2]), tzOffsetMinutes);
      if (candidate.getTime() <= afterMs + 60_000) continue;
      const candParts = utcToLocalParts(candidate, tzOffsetMinutes);
      const bucketKey = `${channelId}|${candParts.minuteBucket}`;
      if (occupied.has(bucketKey)) continue;
      return { utcIso: candidate.toISOString(), localParts: candParts, bucketKey };
    }
  }
  return null;
}

/**
 * Compact, secret-free snapshot of workspace state injected into the AI prompt.
 */
function buildWorkspaceSnapshot(db, config, env = process.env) {
  const analytics = buildAnalytics(db, config);
  const channels = db
    .prepare('SELECT * FROM channels ORDER BY sort_order ASC, created_at ASC')
    .all()
    .map((c) => {
      const resolved = resolveEffectiveMode(c, config, env);
      const slots = db
        .prepare('SELECT id, day_of_week, time_hhmm, label FROM slot_rules WHERE channel_id = ? AND enabled = 1 ORDER BY day_of_week, time_hhmm')
        .all(c.id)
        .map((s) => ({ id: s.id, day: s.day_of_week, dayName: DAY_NAMES[s.day_of_week], time: s.time_hhmm, label: redactForPrompt(s.label).slice(0, 40) }));
      return {
        id: c.id,
        platform: c.platform,
        name: redactForPrompt(c.name).slice(0, 60),
        active: Boolean(c.active),
        connectionMode: c.connection_mode,
        effectiveMode: resolved.mode,
        dailyCap: c.daily_cap,
        slots,
      };
    });

  const postRows = db
    .prepare('SELECT id, title, global_caption, pillar, is_demo, source_ref, created_at FROM posts ORDER BY created_at DESC LIMIT 40')
    .all();
  const targetStmt = db.prepare(`
    SELECT pt.id, pt.channel_id, pt.status, pt.scheduled_at, pt.publish_mode, pt.last_error, c.name AS channel_name, c.platform
    FROM post_targets pt
    JOIN channels c ON c.id = pt.channel_id
    WHERE pt.post_id = ?
    ORDER BY c.sort_order ASC, pt.created_at ASC
  `);
  const posts = postRows.map((p) => ({
    id: p.id,
    title: redactForPrompt(p.title).slice(0, 90),
    captionSnippet: redactForPrompt(p.global_caption).slice(0, 110),
    pillar: redactForPrompt(p.pillar).slice(0, 40),
    isDemo: Boolean(p.is_demo),
    sourceRef: cleanText(p.source_ref || '', 40),
    targets: targetStmt.all(p.id).map((t) => {
      const lp = t.scheduled_at ? utcToLocalParts(t.scheduled_at, config.tzOffsetMinutes) : null;
      return {
        id: t.id,
        channelId: t.channel_id,
        channelName: redactForPrompt(t.channel_name).slice(0, 40),
        platform: t.platform,
        status: t.status,
        scheduledLocal: lp ? `${lp.dateKey}T${lp.timeKey}` : null,
        publishMode: t.publish_mode,
        ...(t.last_error ? { lastError: redactForPrompt(t.last_error).slice(0, 80) } : {}),
      };
    }),
  }));

  const media = db
    .prepare(`SELECT m.id, m.original_name, m.media_kind, (SELECT COUNT(*) FROM post_media pm WHERE pm.media_id = m.id) AS usage_count FROM media_assets m ORDER BY m.created_at DESC LIMIT 25`)
    .all()
    .map((m) => ({
      id: m.id,
      name: redactForPrompt(m.original_name).slice(0, 60),
      kind: m.media_kind,
      inUse: Number(m.usage_count) > 0,
    }));

  let importBundles = [];
  try {
    const scan = scanReadyBundles(config);
    importBundles = (scan.bundles || []).slice(0, 15).map((b) => ({
      relFolder: b.relFolder,
      episodeName: redactForPrompt(b.episodeName).slice(0, 60),
      mediaCount: b.mediaCount,
      hasCaption: b.hasCaption,
    }));
  } catch {
    importBundles = [];
  }

  return {
    tzLabel: config.tzLabel,
    livePublishEnabled: Boolean(config.livePublishEnabled),
    summary: {
      counts: analytics.byStatus,
      demoPostCount: analytics.demoPostCount,
      mediaCount: analytics.mediaCount,
      activeChannels: analytics.channelCount,
      totalViews: analytics.totalViews,
      overallEngagementRate: analytics.overallEngagementRate,
    },
    channels,
    posts,
    media,
    importBundles,
  };
}

function resolveTargetIds(db, action) {
  const fromTargetIds = uniqueStrings(action.targetIds || (action.targetId ? [action.targetId] : []));
  const fromPostIds = uniqueStrings(action.postIds || (action.postId ? [action.postId] : []));
  const ids = new Set(fromTargetIds);
  if (fromPostIds.length) {
    const stmt = db.prepare('SELECT id FROM post_targets WHERE post_id = ?');
    for (const pid of fromPostIds) {
      for (const row of stmt.all(pid)) ids.add(row.id);
    }
  }
  return [...ids].slice(0, MAX_BATCH_ITEMS);
}

function loadTargetDetail(db, targetId) {
  return db
    .prepare(
      `SELECT pt.*, p.title AS post_title, p.global_caption, p.first_comment, p.is_demo, p.source_ref,
              c.name AS channel_name, c.platform, c.connection_mode, c.env_token_key, c.account_external_id,
              c.webhook_url, c.active AS channel_active,
              (SELECT COUNT(*) FROM post_media pm WHERE pm.post_id = pt.post_id) AS media_count
       FROM post_targets pt
       JOIN posts p ON p.id = pt.post_id
       JOIN channels c ON c.id = pt.channel_id
       WHERE pt.id = ?`
    )
    .get(targetId);
}

function buildActionPreview(db, config, env, rawAction, virtualBuckets) {
  if (!rawAction || typeof rawAction !== 'object') return null;
  const type = cleanText(rawAction.type, 50);
  const warnings = [];
  const items = [];
  let risk = 'low';
  let title = '';
  let summary = '';
  let blockedReason = '';
  let payload = null;
  let publishMode = null;

  const getChannel = (id) => db.prepare('SELECT * FROM channels WHERE id = ?').get(cleanText(id, 120));
  const getPost = (id) => db.prepare('SELECT * FROM posts WHERE id = ?').get(cleanText(id, 120));

  switch (type) {
    case 'create_post': {
      const postTitle = cleanText(rawAction.title, 180);
      const caption = cleanText(rawAction.caption ?? rawAction.globalCaption, 10000);
      const firstComment = cleanText(rawAction.firstComment, 2200);
      const pillar = cleanText(rawAction.pillar, 60) || 'Umum';
      const channelIds = uniqueStrings(rawAction.channelIds || (rawAction.channelId ? [rawAction.channelId] : []));
      const mediaIds = uniqueStrings(rawAction.mediaIds, 10);
      const mode = ['draft', 'next_slot', 'schedule', 'publish_now'].includes(rawAction.mode || rawAction.action)
        ? (rawAction.mode || rawAction.action)
        : 'draft';
      const scheduledLocal = cleanText(rawAction.scheduledLocal, 40);

      if (!channelIds.length) {
        blockedReason = 'Pilih minimal 1 channel tujuan untuk membuat postingan.';
      } else {
        const validMedia = mediaIds.filter((mid) => Boolean(db.prepare('SELECT id FROM media_assets WHERE id = ?').get(mid)));
        if (validMedia.length !== mediaIds.length) warnings.push('Sebagian media tidak ditemukan dan diabaikan.');
        let parsedUtc = null;
        if (mode === 'schedule') {
          parsedUtc = parseToUtcIso(scheduledLocal, config.tzOffsetMinutes);
          if (!parsedUtc) blockedReason = `Waktu jadwal tidak valid (${config.tzLabel}): ${scheduledLocal || '(kosong)'}`;
        }
        const resolvedChannels = [];
        let hasLive = false;
        let hasWebhook = false;
        const valErrors = [];
        for (const cid of channelIds) {
          const ch = getChannel(cid);
          if (!ch) {
            blockedReason = `Channel tidak ditemukan: ${cid}`;
            break;
          }
          const resolved = resolveEffectiveMode(ch, config, env);
          if (mode !== 'draft' && (!ch.active || (ch.connection_mode === 'live' && resolved.mode !== 'live'))) {
            blockedReason = `Channel ${ch.name} belum aktif atau koneksi live belum siap (${resolved.reason}).`;
            break;
          }
          const val = validateForPlatform(ch.platform, { caption, title: postTitle, firstComment: firstComment || ch.default_first_comment || '', mediaCount: validMedia.length });
          if (val.errors.length) valErrors.push(...val.errors);
          if (mode === 'publish_now') {
            if (resolved.mode === 'live') hasLive = true;
            if (resolved.mode === 'webhook') hasWebhook = true;
          }
          let detail = 'Draft (tanpa jadwal)';
          if (mode === 'schedule' && parsedUtc) detail = `Jadwal: ${formatLocalLabel(parsedUtc, config.tzOffsetMinutes, config.tzLabel)}`;
          if (mode === 'next_slot') {
            const slot = findNextSlotAvoiding(db, ch.id, config.tzOffsetMinutes, nowUtcIso(), virtualBuckets);
            if (!slot) {
              blockedReason = `Channel ${ch.name} belum punya slot jadwal aktif.`;
              break;
            }
            virtualBuckets.add(slot.bucketKey);
            detail = `Slot berikutnya: ${formatLocalLabel(slot.utcIso, config.tzOffsetMinutes, config.tzLabel)}`;
          }
          if (mode === 'publish_now') detail = `Terbitkan langsung (${resolved.mode})`;
          resolvedChannels.push(ch.id);
          items.push({ label: ch.name, detail, status: resolved.mode });
        }
        if (!blockedReason && valErrors.length) blockedReason = valErrors.join(' ');
        if (!blockedReason) {
          title =
            mode === 'draft'
              ? 'Buat Draft Postingan Baru'
              : mode === 'publish_now'
                ? 'Buat & Terbitkan Postingan'
                : 'Buat & Jadwalkan Postingan';
          summary = `"${postTitle || caption.slice(0, 50)}" ke ${items.length} channel.`;
          if (mode === 'publish_now') {
            publishMode = hasLive ? 'live' : hasWebhook ? 'webhook' : 'dry_run';
            risk = hasLive ? 'high' : 'medium';
            if (hasLive) warnings.push('Mode LIVE aktif — konten akan langsung dipublikasikan ke platform!');
            else if (hasWebhook) warnings.push('Payload akan dikirim langsung ke webhook aktif.');
            else warnings.push('Berjalan dalam mode simulasi aman (dry-run).');
          } else if (mode !== 'draft') {
            risk = 'medium';
          }
          payload = { type, title: postTitle, caption, firstComment, pillar, channelIds: resolvedChannels, mediaIds: validMedia, mode, scheduledLocal: mode === 'schedule' ? scheduledLocal : '' };
        }
      }
      break;
    }

    case 'update_post': {
      const post = getPost(rawAction.postId);
      if (!post) {
        blockedReason = 'Postingan yang ingin diubah tidak ditemukan.';
        break;
      }
      const nextTitle = rawAction.title !== undefined ? cleanText(rawAction.title, 180) : post.title;
      const nextCaption =
        rawAction.caption !== undefined || rawAction.globalCaption !== undefined
          ? cleanText(rawAction.caption ?? rawAction.globalCaption, 10000)
          : post.global_caption;
      const nextFirstComment = rawAction.firstComment !== undefined ? cleanText(rawAction.firstComment, 2200) : post.first_comment;
      const nextPillar = rawAction.pillar !== undefined ? (cleanText(rawAction.pillar, 60) || 'Umum') : post.pillar;
      const mediaIds = Array.isArray(rawAction.mediaIds)
        ? uniqueStrings(rawAction.mediaIds, 10).filter((mid) => Boolean(db.prepare('SELECT id FROM media_assets WHERE id = ?').get(mid)))
        : null;
      const mediaCount = mediaIds
        ? mediaIds.length
        : db.prepare('SELECT COUNT(*) AS c FROM post_media WHERE post_id = ?').get(post.id).c;
      const targets = db.prepare('SELECT pt.*, c.platform, c.default_first_comment AS channel_default_first_comment FROM post_targets pt JOIN channels c ON c.id = pt.channel_id WHERE pt.post_id = ?').all(post.id);
      const valErrors = [];
      for (const t of targets) {
        const val = validateForPlatform(t.platform, {
          caption: t.caption_override ?? nextCaption,
          title: t.title_override ?? nextTitle,
          firstComment: t.first_comment_override ?? (nextFirstComment || t.channel_default_first_comment || ''),
          mediaCount,
        });
        if (val.errors.length) valErrors.push(...val.errors);
      }
      if (valErrors.length) {
        blockedReason = valErrors.join(' ');
        break;
      }
      if (nextTitle !== post.title) items.push({ label: 'Judul baru', detail: nextTitle || '(kosong)' });
      if (nextCaption !== post.global_caption) items.push({ label: 'Caption baru', detail: nextCaption.slice(0, 140) + (nextCaption.length > 140 ? '…' : '') });
      if (nextFirstComment !== post.first_comment) items.push({ label: 'Komentar pertama', detail: nextFirstComment.slice(0, 100) || '(dihapus)' });
      if (nextPillar !== post.pillar) items.push({ label: 'Pilar', detail: `${post.pillar} → ${nextPillar}` });
      if (mediaIds) items.push({ label: 'Media', detail: `${mediaIds.length} aset terlampir` });
      if (!items.length) {
        blockedReason = 'Tidak ada perubahan yang diminta pada postingan ini.';
        break;
      }
      title = 'Perbarui Postingan';
      summary = `Mengubah "${post.title || post.id}".`;
      risk = 'low';
      payload = { type, postId: post.id, title: nextTitle, caption: nextCaption, firstComment: nextFirstComment, pillar: nextPillar, ...(mediaIds ? { mediaIds } : {}) };
      break;
    }

    case 'duplicate_post': {
      const post = getPost(rawAction.postId);
      if (!post) {
        blockedReason = 'Postingan tidak ditemukan.';
        break;
      }
      title = 'Duplikat Postingan';
      summary = `Salin "${post.title || post.id}" menjadi draft baru.`;
      items.push({ label: post.title || post.id, detail: 'Salinan dibuat sebagai draft tanpa jadwal' });
      risk = 'low';
      payload = { type, postId: post.id };
      break;
    }

    case 'delete_post': {
      const post = getPost(rawAction.postId);
      if (!post) {
        blockedReason = 'Postingan tidak ditemukan.';
        break;
      }
      const targetCount = db.prepare('SELECT COUNT(*) AS c FROM post_targets WHERE post_id = ?').get(post.id).c;
      title = 'Hapus Postingan Permanen';
      summary = `Hapus "${post.title || post.id}" beserta ${targetCount} targetnya.`;
      items.push({ label: post.title || post.id, detail: `${targetCount} target akan ikut terhapus` });
      warnings.push('Tindakan ini permanen dan tidak bisa dibatalkan.');
      risk = 'high';
      payload = { type, postId: post.id };
      break;
    }

    case 'schedule_targets': {
      const schedulePairs = [];
      if (Array.isArray(rawAction.schedules) && rawAction.schedules.length) {
        for (const entry of rawAction.schedules.slice(0, MAX_BATCH_ITEMS)) {
          const dt = cleanText(entry?.scheduledLocal, 40);
          if (!dt) continue;
          const ids = resolveTargetIds(db, entry);
          for (const id of ids) schedulePairs.push({ targetId: id, scheduledLocal: dt });
        }
      } else {
        const dt = cleanText(rawAction.scheduledLocal, 40);
        const startDate = cleanText(rawAction.startDate, 20);
        const timeHhmm = /^([01]\d|2[0-3]):[0-5]\d$/.test(cleanText(rawAction.timeHhmm, 10)) ? cleanText(rawAction.timeHhmm, 10) : '19:00';
        const ids = resolveTargetIds(db, rawAction);
        if (dt) {
          for (const id of ids) schedulePairs.push({ targetId: id, scheduledLocal: dt });
        } else if (startDate && /^\d{4}-\d{2}-\d{2}$/.test(startDate)) {
          const startMs = Date.parse(`${startDate}T00:00:00Z`);
          ids.forEach((id, idx) => {
            const dKey = new Date(startMs + idx * 86400000).toISOString().slice(0, 10);
            schedulePairs.push({ targetId: id, scheduledLocal: `${dKey}T${timeHhmm}` });
          });
        } else if (rawAction.useSourceDate) {
          for (const id of ids) {
            const detail = loadTargetDetail(db, id);
            const match = /^assistant:(\d{4}-\d{2}-\d{2})$/.exec(detail?.source_ref || '');
            if (match) schedulePairs.push({ targetId: id, scheduledLocal: `${match[1]}T${timeHhmm}` });
          }
        }
      }
      if (!schedulePairs.length) {
        blockedReason = 'Target atau tanggal/waktu jadwal belum lengkap.';
        break;
      }
      const seen = new Set();
      const entries = [];
      let pastCount = 0;
      for (const pair of schedulePairs) {
        if (seen.has(pair.targetId)) continue;
        seen.add(pair.targetId);
        const detail = loadTargetDetail(db, pair.targetId);
        if (!detail) {
          warnings.push(`Target ${pair.targetId} tidak ditemukan dan dilewati.`);
          continue;
        }
        if (detail.status === 'published' || detail.status === 'publishing') {
          warnings.push(`"${detail.post_title}" (${detail.channel_name}) sudah ${detail.status} dan dilewati.`);
          continue;
        }
        if (!detail.channel_active) {
          warnings.push(`Channel ${detail.channel_name} nonaktif.`);
        }
        const utcIso = parseToUtcIso(pair.scheduledLocal, config.tzOffsetMinutes);
        if (!utcIso) {
          blockedReason = `Tanggal/waktu tidak valid (${config.tzLabel}): ${pair.scheduledLocal}`;
          break;
        }
        if (Date.parse(utcIso) <= Date.now()) pastCount++;
        const prevLabel = detail.scheduled_at ? formatLocalLabel(detail.scheduled_at, config.tzOffsetMinutes, config.tzLabel) : 'Tanpa jadwal';
        entries.push({ targetId: detail.id, scheduledLocal: pair.scheduledLocal });
        items.push({
          label: `${detail.post_title || detail.post_id} · ${detail.channel_name}`,
          detail: `${prevLabel} → ${formatLocalLabel(utcIso, config.tzOffsetMinutes, config.tzLabel)}`,
          status: detail.status,
        });
      }
      if (!blockedReason && !entries.length) {
        blockedReason = 'Tidak ada target valid yang bisa dijadwalkan.';
        break;
      }
      if (!blockedReason) {
        if (pastCount > 0) warnings.push(`${pastCount} jadwal berada di waktu lampau — akan langsung terproses saat antrean berjalan.`);
        title = `Jadwalkan ${entries.length} Target Konten`;
        summary = `Mengubah status menjadi terjadwal (${config.tzLabel}).`;
        risk = 'medium';
        payload = { type, entries };
      }
      break;
    }

    case 'next_slot_targets': {
      const ids = resolveTargetIds(db, rawAction);
      if (!ids.length) {
        blockedReason = 'Pilih minimal 1 draft atau target untuk dimasukkan ke slot berikutnya.';
        break;
      }
      const targetIds = [];
      for (const id of ids) {
        const detail = loadTargetDetail(db, id);
        if (!detail) continue;
        if (detail.status === 'published' || detail.status === 'publishing') {
          warnings.push(`"${detail.post_title}" (${detail.channel_name}) sudah ${detail.status} dan dilewati.`);
          continue;
        }
        const slot = findNextSlotAvoiding(db, detail.channel_id, config.tzOffsetMinutes, nowUtcIso(), virtualBuckets);
        if (!slot) {
          warnings.push(`Channel ${detail.channel_name} belum punya slot jadwal aktif.`);
          continue;
        }
        virtualBuckets.add(slot.bucketKey);
        targetIds.push(detail.id);
        items.push({
          label: `${detail.post_title || detail.post_id} · ${detail.channel_name}`,
          detail: `Slot tersedia: ${formatLocalLabel(slot.utcIso, config.tzOffsetMinutes, config.tzLabel)}`,
          status: detail.status,
        });
      }
      if (!targetIds.length) {
        blockedReason = 'Tidak ada target valid atau slot aktif untuk dijadwalkan.';
        break;
      }
      title = `Masukkan ${targetIds.length} Target ke Slot Berikutnya`;
      summary = 'Alokasi otomatis menghindari bentrok jadwal yang sudah ada.';
      risk = 'medium';
      payload = { type, targetIds };
      break;
    }

    case 'unschedule_targets': {
      const ids = resolveTargetIds(db, rawAction);
      const targetIds = [];
      for (const id of ids) {
        const detail = loadTargetDetail(db, id);
        if (!detail || detail.status === 'published' || detail.status === 'publishing') continue;
        targetIds.push(detail.id);
        items.push({
          label: `${detail.post_title || detail.post_id} · ${detail.channel_name}`,
          detail: `${detail.status} → draft (jadwal dihapus)`,
        });
      }
      if (!targetIds.length) {
        blockedReason = 'Tidak ada target terjadwal/gagal yang bisa dikembalikan ke draft.';
        break;
      }
      title = `Kembalikan ${targetIds.length} Target ke Draft`;
      summary = 'Menghapus jadwal dan mengembalikan status ke draft.';
      risk = 'low';
      payload = { type, targetIds };
      break;
    }

    case 'publish_targets': {
      const ids = resolveTargetIds(db, rawAction);
      if (!ids.length) {
        blockedReason = 'Pilih minimal 1 draft atau target untuk diterbitkan.';
        break;
      }
      const targetIds = [];
      let hasLive = false;
      let hasWebhook = false;
      for (const id of ids) {
        const detail = loadTargetDetail(db, id);
        if (!detail) continue;
        if (detail.status === 'published' || detail.status === 'publishing') {
          warnings.push(`"${detail.post_title}" (${detail.channel_name}) sudah ${detail.status} dan dilewati.`);
          continue;
        }
        const resolved = resolveEffectiveMode(detail, config, env);
        if (detail.is_demo && resolved.mode !== 'dry_run') {
          warnings.push(`Konten contoh "${detail.post_title}" hanya boleh disimulasikan (dry-run).`);
          continue;
        }
        if (detail.connection_mode === 'live' && resolved.mode !== 'live') {
          warnings.push(`"${detail.channel_name}" belum siap live (${resolved.reason}).`);
        }
        if (resolved.mode === 'live') hasLive = true;
        if (resolved.mode === 'webhook') hasWebhook = true;
        targetIds.push(detail.id);
        items.push({
          label: `${detail.post_title || detail.post_id} · ${detail.channel_name}`,
          detail: `Terbitkan sekarang (${resolved.mode})`,
          status: resolved.mode,
        });
      }
      if (!targetIds.length) {
        blockedReason = 'Tidak ada target yang bisa diterbitkan saat ini.';
        break;
      }
      publishMode = hasLive ? 'live' : hasWebhook ? 'webhook' : 'dry_run';
      title = `Terbitkan Sekarang (${targetIds.length} Target)`;
      summary = hasLive
        ? 'Sebagian/semua target akan dipublikasikan langsung ke platform live.'
        : hasWebhook
          ? 'Payload akan dikirim langsung ke webhook aktif.'
          : 'Akan dijalankan dalam mode simulasi aman (dry-run).';
      risk = hasLive ? 'high' : 'medium';
      if (hasLive) warnings.push('Mode LIVE aktif — postingan tidak dapat ditarik kembali setelah terbit!');
      else if (hasWebhook) warnings.push('Akan memicu webhook eksternal (n8n/Make).');
      else warnings.push('LIVE_PUBLISH_ENABLED belum aktif atau channel masih simulasi — tidak ada postingan keluar.');
      payload = { type, targetIds };
      break;
    }

    case 'retry_targets': {
      const ids = resolveTargetIds(db, rawAction);
      const targetIds = [];
      let hasLive = false;
      for (const id of ids) {
        const detail = loadTargetDetail(db, id);
        if (!detail || detail.status !== 'failed') continue;
        const resolved = resolveEffectiveMode(detail, config, env);
        if (resolved.mode === 'live') hasLive = true;
        targetIds.push(detail.id);
        items.push({
          label: `${detail.post_title || detail.post_id} · ${detail.channel_name}`,
          detail: `Coba terbitkan ulang (${resolved.mode})`,
          status: resolved.mode,
        });
      }
      if (!targetIds.length) {
        blockedReason = 'Tidak ada target berstatus gagal (failed) yang dipilih.';
        break;
      }
      publishMode = hasLive ? 'live' : 'dry_run';
      title = `Ulangi ${targetIds.length} Target Gagal`;
      summary = 'Menjadwalkan ulang ke waktu sekarang dan langsung memproses publikasi.';
      risk = hasLive ? 'high' : 'medium';
      if (hasLive) warnings.push('Mode LIVE aktif — target akan langsung dicoba terbit ke platform!');
      payload = { type, targetIds };
      break;
    }

    case 'scheduler_tick': {
      const nowIso = nowUtcIso();
      const due = db
        .prepare(
          `SELECT pt.id, p.title AS post_title, c.name AS channel_name, c.connection_mode, c.env_token_key,
                  c.account_external_id, c.webhook_url, c.active AS channel_active, pt.scheduled_at
           FROM post_targets pt
           JOIN posts p ON p.id = pt.post_id
           JOIN channels c ON c.id = pt.channel_id
           WHERE pt.status = 'scheduled' AND pt.scheduled_at IS NOT NULL AND pt.scheduled_at <= ?
           ORDER BY pt.scheduled_at ASC LIMIT 25`
        )
        .all(nowIso);
      let hasLive = false;
      for (const d of due) {
        const resolved = resolveEffectiveMode(d, config, env);
        if (resolved.mode === 'live') hasLive = true;
        items.push({
          label: `${d.post_title || d.id} · ${d.channel_name}`,
          detail: `Jatuh tempo ${formatLocalLabel(d.scheduled_at, config.tzOffsetMinutes, config.tzLabel)} (${resolved.mode})`,
          status: resolved.mode,
        });
      }
      title = 'Jalankan Antrean Jatuh Tempo';
      summary = due.length
        ? `${due.length} target jatuh tempo akan diproses sekarang.`
        : 'Tidak ada target jatuh tempo saat ini; tetap aman untuk dicek ulang.';
      risk = hasLive ? 'high' : 'medium';
      if (hasLive) warnings.push('Terdapat target mode LIVE yang jatuh tempo.');
      payload = { type };
      break;
    }

    case 'delete_target': {
      const ids = resolveTargetIds(db, rawAction);
      const targetIds = [];
      for (const id of ids) {
        const detail = loadTargetDetail(db, id);
        if (!detail) continue;
        targetIds.push(detail.id);
        items.push({
          label: `${detail.post_title || detail.post_id} · ${detail.channel_name}`,
          detail: `Status saat ini: ${detail.status}`,
        });
      }
      if (!targetIds.length) {
        blockedReason = 'Target tidak ditemukan.';
        break;
      }
      title = `Hapus ${targetIds.length} Target`;
      summary = 'Postingan tanpa sisa target akan ikut terhapus otomatis.';
      warnings.push('Tindakan ini permanen dan tidak bisa dibatalkan.');
      risk = 'high';
      payload = { type, targetIds };
      break;
    }

    case 'update_metrics': {
      const targetId = cleanText(rawAction.targetId, 120);
      const detail = loadTargetDetail(db, targetId);
      if (!detail) {
        blockedReason = 'Target untuk pembaruan metrik tidak ditemukan.';
        break;
      }
      const metrics = {
        views: nonNegInt(rawAction.views),
        likes: nonNegInt(rawAction.likes),
        comments: nonNegInt(rawAction.comments),
        saves: nonNegInt(rawAction.saves),
        shares: nonNegInt(rawAction.shares),
        notes: cleanText(rawAction.notes, 300),
      };
      title = 'Simpan Metrik Performa';
      summary = `Untuk "${detail.post_title || detail.post_id}" (${detail.channel_name}).`;
      items.push({
        label: detail.channel_name,
        detail: `${metrics.views} views · ${metrics.likes} likes · ${metrics.comments} komentar · ${metrics.saves} simpan · ${metrics.shares} bagikan`,
      });
      risk = 'low';
      payload = { type, targetId: detail.id, ...metrics };
      break;
    }

    case 'create_channel': {
      const spec = getPlatform(cleanText(rawAction.platform, 40));
      const name = cleanText(rawAction.name, 80);
      if (!spec) {
        blockedReason = 'Platform channel tidak valid.';
        break;
      }
      if (!name) {
        blockedReason = 'Nama channel wajib diisi.';
        break;
      }
      const connectionMode = ['dry_run', 'webhook'].includes(rawAction.connectionMode) ? rawAction.connectionMode : 'dry_run';
      const webhookUrl = cleanText(rawAction.webhookUrl, 500);
      if (connectionMode === 'webhook' && webhookUrl) {
        const chk = validateWebhookUrl(webhookUrl, { allowLocal: config.allowLocalWebhooks });
        if (!chk.ok) {
          blockedReason = chk.error;
          break;
        }
      }
      const dailyCap = Math.max(1, Math.min(25, Number(rawAction.dailyCap) || 3));
      const handle = cleanText(rawAction.handle, 80);
      const brandGroup = cleanText(rawAction.brandGroup, 60) || 'Utama';
      const notes = cleanText(rawAction.notes, 400);
      title = 'Tambah Channel Baru';
      summary = `${name} (${spec.label}) · mode ${connectionMode}`;
      items.push({ label: name, detail: `${spec.label} · batas ${dailyCap}/hari · ${handle || 'tanpa handle'}` });
      risk = 'low';
      payload = { type, platform: spec.id, name, handle, brandGroup, connectionMode, webhookUrl, dailyCap, notes };
      break;
    }

    case 'update_channel': {
      const ch = getChannel(rawAction.channelId);
      if (!ch) {
        blockedReason = 'Channel tidak ditemukan.';
        break;
      }
      const nextName = rawAction.name !== undefined ? cleanText(rawAction.name, 80) : ch.name;
      if (!nextName) {
        blockedReason = 'Nama channel wajib diisi.';
        break;
      }
      const nextMode =
        rawAction.connectionMode !== undefined && ['dry_run', 'live', 'webhook'].includes(rawAction.connectionMode)
          ? rawAction.connectionMode
          : ch.connection_mode;
      if (ch.env_token_key === 'META_OAUTH' && nextMode !== ch.connection_mode) {
        blockedReason = 'Gunakan tombol Hubungkan Meta untuk mengubah mode koneksi OAuth.';
        break;
      }
      const nextActive = rawAction.active !== undefined ? Boolean(rawAction.active) : Boolean(ch.active);
      const nextHandle = rawAction.handle !== undefined ? cleanText(rawAction.handle, 80) : ch.handle;
      const nextBrandGroup = rawAction.brandGroup !== undefined ? (cleanText(rawAction.brandGroup, 60) || 'Utama') : ch.brand_group;
      const nextDailyCap = rawAction.dailyCap !== undefined ? Math.max(1, Math.min(25, Number(rawAction.dailyCap) || 3)) : ch.daily_cap;
      const nextNotes = rawAction.notes !== undefined ? cleanText(rawAction.notes, 400) : ch.notes;
      title = 'Perbarui Pengaturan Channel';
      summary = `Ubah channel "${ch.name}".`;
      if (nextActive !== Boolean(ch.active)) items.push({ label: 'Status', detail: nextActive ? 'Aktif' : 'Nonaktif' });
      if (nextName !== ch.name) items.push({ label: 'Nama', detail: `${ch.name} → ${nextName}` });
      if (nextHandle !== ch.handle) items.push({ label: 'Handle', detail: nextHandle || '(kosong)' });
      if (nextDailyCap !== ch.daily_cap) items.push({ label: 'Batas harian', detail: `${ch.daily_cap} → ${nextDailyCap}` });
      if (nextMode !== ch.connection_mode) items.push({ label: 'Mode koneksi', detail: `${ch.connection_mode} → ${nextMode}` });
      if (!items.length) items.push({ label: ch.name, detail: 'Perbarui detail channel' });
      risk = nextMode === 'live' && ch.connection_mode !== 'live' ? 'high' : 'low';
      payload = { type, channelId: ch.id, name: nextName, handle: nextHandle, brandGroup: nextBrandGroup, connectionMode: nextMode, dailyCap: nextDailyCap, active: nextActive, notes: nextNotes };
      break;
    }

    case 'delete_channel': {
      const ch = getChannel(rawAction.channelId);
      if (!ch) {
        blockedReason = 'Channel tidak ditemukan.';
        break;
      }
      title = 'Hapus Channel Permanen';
      summary = `Hapus "${ch.name}" beserta seluruh slot & target yang terikat.`;
      items.push({ label: ch.name, detail: `Platform: ${ch.platform}` });
      warnings.push('Tindakan ini permanen dan menghapus target terkait.');
      risk = 'high';
      payload = { type, channelId: ch.id };
      break;
    }

    case 'add_slot': {
      const ch = getChannel(rawAction.channelId);
      const dow = Number(rawAction.dayOfWeek);
      const hhmm = cleanText(rawAction.timeHhmm, 10);
      if (!ch) {
        blockedReason = 'Channel tidak ditemukan.';
        break;
      }
      if (!Number.isInteger(dow) || dow < 0 || dow > 6 || !/^([01]\d|2[0-3]):[0-5]\d$/.test(hhmm)) {
        blockedReason = 'Hari (0=Minggu..6=Sabtu) atau jam (HH:mm) slot tidak valid.';
        break;
      }
      const label = cleanText(rawAction.label, 50);
      title = 'Tambah Slot Jadwal Rutin';
      summary = `${ch.name} · setiap ${DAY_NAMES[dow]} pukul ${hhmm} ${config.tzLabel}`;
      items.push({ label: ch.name, detail: `${DAY_NAMES[dow]} ${hhmm} ${label ? `(${label})` : ''}` });
      risk = 'low';
      payload = { type, channelId: ch.id, dayOfWeek: dow, timeHhmm: hhmm, label };
      break;
    }

    case 'delete_slot': {
      const slot = db.prepare('SELECT sr.*, c.name AS channel_name FROM slot_rules sr JOIN channels c ON c.id = sr.channel_id WHERE sr.id = ?').get(cleanText(rawAction.slotId, 120));
      if (!slot) {
        blockedReason = 'Slot jadwal tidak ditemukan.';
        break;
      }
      title = 'Hapus Slot Jadwal Rutin';
      summary = `${slot.channel_name} · ${DAY_NAMES[slot.day_of_week]} ${slot.time_hhmm}`;
      items.push({ label: slot.channel_name, detail: `${DAY_NAMES[slot.day_of_week]} ${slot.time_hhmm} akan dihapus` });
      risk = 'medium';
      payload = { type, slotId: slot.id };
      break;
    }

    case 'import_bundle': {
      const relFolder = cleanText(rawAction.relFolder, 300);
      const channelIds = uniqueStrings(rawAction.channelIds || (rawAction.channelId ? [rawAction.channelId] : []));
      const mode = ['draft', 'next_slot', 'schedule'].includes(rawAction.mode) ? rawAction.mode : 'draft';
      const scheduledLocal = cleanText(rawAction.scheduledLocal, 40);
      if (!relFolder) {
        blockedReason = 'Folder paket Siap Upload belum dipilih.';
        break;
      }
      const scan = scanReadyBundles(config);
      const bundle = (scan.bundles || []).find((b) => b.relFolder === relFolder);
      if (!bundle) {
        blockedReason = `Paket Siap Upload tidak ditemukan: ${relFolder}`;
        break;
      }
      const activeChannels = channelIds.length
        ? channelIds.map(getChannel).filter(Boolean)
        : db.prepare('SELECT * FROM channels WHERE active = 1 ORDER BY sort_order ASC LIMIT 1').all();
      if (!activeChannels.length) {
        blockedReason = 'Tidak ada channel aktif untuk menyimpan hasil impor.';
        break;
      }
      if (mode === 'schedule' && !parseToUtcIso(scheduledLocal, config.tzOffsetMinutes)) {
        blockedReason = `Waktu jadwal tidak valid: ${scheduledLocal}`;
        break;
      }
      title = 'Impor Paket Siap Upload';
      summary = `"${bundle.episodeName}" (${bundle.mediaCount} media) → ${activeChannels.map((c) => c.name).join(', ')}`;
      items.push({ label: bundle.episodeName, detail: `Mode simpan: ${mode}${mode === 'schedule' ? ` (${scheduledLocal} ${config.tzLabel})` : ''}` });
      risk = mode === 'draft' ? 'low' : 'medium';
      payload = { type, relFolder, channelIds: activeChannels.map((c) => c.id), mode, scheduledLocal: mode === 'schedule' ? scheduledLocal : '' };
      break;
    }

    case 'delete_media': {
      const mediaId = cleanText(rawAction.mediaId, 120);
      const media = db.prepare('SELECT m.*, (SELECT COUNT(*) FROM post_media pm WHERE pm.media_id = m.id) AS usage_count FROM media_assets m WHERE m.id = ?').get(mediaId);
      if (!media) {
        blockedReason = 'Aset media tidak ditemukan.';
        break;
      }
      if (Number(media.usage_count) > 0) {
        blockedReason = `Media "${media.original_name}" sedang dipakai oleh ${media.usage_count} postingan dan tidak boleh dihapus.`;
        break;
      }
      title = 'Hapus Media Permanen';
      summary = `Hapus file "${media.original_name}" dari pustaka media.`;
      items.push({ label: media.original_name, detail: `${media.media_kind} · tidak sedang dipakai` });
      warnings.push('File akan dihapus permanen dari disk.');
      risk = 'high';
      payload = { type, mediaId: media.id };
      break;
    }

    case 'load_demo': {
      title = 'Muat Postingan Contoh';
      summary = 'Tambahkan 3 postingan contoh simulasi (dry-run) ke kalender & antrean.';
      items.push({ label: 'Demo Seed', detail: 'Hanya berjalan pada channel simulasi aman' });
      risk = 'low';
      payload = { type };
      break;
    }

    case 'delete_demo': {
      const count = db.prepare('SELECT COUNT(*) AS c FROM posts WHERE is_demo = 1').get().c;
      if (!count) {
        blockedReason = 'Tidak ada postingan contoh untuk dihapus.';
        break;
      }
      title = 'Hapus Semua Postingan Contoh';
      summary = `Hapus permanen ${count} postingan contoh (demo).`;
      items.push({ label: 'Postingan demo', detail: `${count} postingan akan dihapus` });
      warnings.push('Tindakan ini permanen.');
      risk = 'high';
      payload = { type };
      break;
    }

    default:
      return null;
  }

  return {
    type,
    title,
    summary,
    risk,
    ...(publishMode ? { publishMode } : {}),
    items,
    warnings,
    ...(blockedReason ? { blockedReason } : {}),
    payload,
  };
}

function saveActionBundle(db, owner, rawPreviews) {
  const executable = rawPreviews.filter((p) => p && !p.blockedReason && p.payload);
  const blocked = rawPreviews.filter((p) => p && p.blockedReason);
  if (!executable.length && !blocked.length) return null;

  let overallRisk = 'low';
  for (const p of executable) overallRisk = elevateRisk(overallRisk, p.risk);
  const summary =
    executable.length === 1
      ? executable[0].title
      : executable.length > 1
        ? `${executable.length} aksi siap dikonfirmasi`
        : blocked[0].blockedReason;

  if (!executable.length) {
    return {
      actionId: null,
      status: 'blocked',
      risk: 'low',
      summary,
      previews: blocked.map(({ payload: _ignored, ...rest }) => rest),
    };
  }

  const actionId = randomUUID();
  const now = Date.now();
  db.prepare('DELETE FROM assistant_actions WHERE expires <= ?').run(now);
  db.prepare(
    'INSERT INTO assistant_actions(id, owner, actions_json, risk_level, summary, status, expires, created_at) VALUES(?,?,?,?,?,?,?,?)'
  ).run(actionId, owner, JSON.stringify(executable.map((e) => e.payload)), overallRisk, summary, 'pending', now + 86400000, now);

  return {
    actionId,
    status: 'pending',
    risk: overallRisk,
    summary,
    previews: rawPreviews.filter(Boolean).map(({ payload: _ignored, ...rest }) => rest),
  };
}

function prepareActions(db, config, env, owner, rawActions) {
  if (!Array.isArray(rawActions) || !rawActions.length) return null;
  const virtualBuckets = new Set();
  const previews = rawActions
    .slice(0, MAX_ACTIONS_PER_TURN)
    .map((raw) => buildActionPreview(db, config, env, raw, virtualBuckets))
    .filter(Boolean);
  return saveActionBundle(db, owner, previews);
}

function preparePlanShortcut(db, config, env, owner, planRow, mode, timeHhmm = '19:00') {
  const safeTime = /^([01]\d|2[0-3]):[0-5]\d$/.test(timeHhmm) ? timeHhmm : '19:00';
  let postIds = [];
  if (planRow.post_ids) {
    try {
      const parsed = JSON.parse(planRow.post_ids);
      if (Array.isArray(parsed)) postIds = parsed.filter((id) => typeof id === 'string');
    } catch {
      postIds = [];
    }
  }
  if (!postIds.length) {
    let items = [];
    try {
      items = JSON.parse(planRow.items || '[]');
    } catch {
      items = [];
    }
    const stmt = db.prepare('SELECT id FROM posts WHERE source_ref = ? ORDER BY created_at DESC LIMIT 1');
    for (const item of items) {
      const found = stmt.get('assistant:' + item.date);
      if (found) postIds.push(found.id);
    }
  }
  if (!postIds.length) {
    return saveActionBundle(db, owner, [
      { type: mode === 'next_slot' ? 'next_slot_targets' : 'schedule_targets', title: 'Jadwalkan Draft Rencana', summary: '', risk: 'low', items: [], warnings: [], blockedReason: 'Draft dari rencana ini tidak ditemukan (mungkin sudah dihapus).' },
    ]);
  }
  const rawAction =
    mode === 'next_slot'
      ? { type: 'next_slot_targets', postIds }
      : { type: 'schedule_targets', postIds, useSourceDate: true, timeHhmm: safeTime };
  return prepareActions(db, config, env, owner, [rawAction]);
}

async function executeSingleAction(db, config, env, fetchImpl, action) {
  const now = nowUtcIso();
  switch (action.type) {
    case 'create_post': {
      const mediaIds = (action.mediaIds || []).filter((mid) => Boolean(db.prepare('SELECT id FROM media_assets WHERE id = ?').get(mid)));
      const prepared = [];
      for (const cid of action.channelIds) {
        const ch = db.prepare('SELECT * FROM channels WHERE id = ?').get(cid);
        if (!ch) throw new Error(`Channel tidak ditemukan: ${cid}`);
        if (action.mode !== 'draft' && (!ch.active || (ch.connection_mode === 'live' && resolveEffectiveMode(ch, config, env).mode !== 'live'))) {
          throw new Error(`Hubungkan akun aktif terlebih dahulu: ${ch.name}`);
        }
        const val = validateForPlatform(ch.platform, {
          caption: action.caption,
          title: action.title,
          firstComment: action.firstComment || ch.default_first_comment || '',
          mediaCount: mediaIds.length,
        });
        if (val.errors.length) throw new Error(val.errors.join(' '));
        let scheduledAt = null;
        let status = 'draft';
        if (action.mode === 'schedule') {
          scheduledAt = parseToUtcIso(action.scheduledLocal, config.tzOffsetMinutes);
          if (!scheduledAt) throw new Error('Waktu jadwal tidak valid.');
          status = 'scheduled';
        } else if (action.mode === 'next_slot') {
          const slot = findNextAvailableSlot(db, ch.id, config.tzOffsetMinutes, nowUtcIso());
          if (!slot) throw new Error(`Channel ${ch.name} belum punya slot aktif.`);
          scheduledAt = slot.utcIso;
          status = 'scheduled';
        } else if (action.mode === 'publish_now') {
          scheduledAt = nowUtcIso();
          status = 'scheduled';
        }
        prepared.push({ id: makeId('tgt'), channelId: ch.id, status, scheduledAt });
      }
      const postId = makeId('post');
      db.exec('BEGIN IMMEDIATE');
      try {
        db.prepare(`
          INSERT INTO posts (id, title, global_caption, first_comment, pillar, tags_json, is_demo, source_ref, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, '[]', 0, 'assistant:shortcut', ?, ?)
        `).run(postId, action.title, action.caption, action.firstComment, action.pillar || 'Umum', now, now);
        mediaIds.forEach((mid, idx) => {
          db.prepare('INSERT INTO post_media (post_id, media_id, position) VALUES (?, ?, ?)').run(postId, mid, idx);
        });
        const insT = db.prepare(`
          INSERT INTO post_targets (id, post_id, channel_id, status, scheduled_at, idempotency_key, publish_mode, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, 'dry_run', ?, ?)
        `);
        for (const pt of prepared) insT.run(pt.id, postId, pt.channelId, pt.status, pt.scheduledAt, makeId('idem'), now, now);
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
      if (action.mode === 'publish_now') {
        const results = [];
        for (const pt of prepared) results.push(await processTarget(db, config, pt.id, { env, fetchImpl }));
        const okCount = results.filter((r) => r.ok).length;
        const failed = results.filter((r) => !r.ok);
        return {
          ok: failed.length === 0,
          type: action.type,
          message: `${okCount}/${results.length} target berhasil diterbitkan.`,
          details: results.map((r) => r.message || r.error || r.reason),
          navigateTo: 'queue',
        };
      }
      return {
        ok: true,
        type: action.type,
        message: `Postingan "${action.title || 'Tanpa judul'}" tersimpan (${action.mode === 'draft' ? 'draft' : 'terjadwal'}) ke ${prepared.length} channel.`,
        navigateTo: action.mode === 'draft' ? 'queue' : 'calendar',
      };
    }

    case 'update_post': {
      const existing = db.prepare('SELECT * FROM posts WHERE id = ?').get(action.postId);
      if (!existing) throw new Error('Postingan tidak ditemukan.');
      const mediaIds = Array.isArray(action.mediaIds) ? action.mediaIds : null;
      db.exec('BEGIN IMMEDIATE');
      try {
        db.prepare('UPDATE posts SET title = ?, global_caption = ?, first_comment = ?, pillar = ?, updated_at = ? WHERE id = ?').run(
          action.title,
          action.caption,
          action.firstComment,
          action.pillar,
          now,
          existing.id
        );
        if (mediaIds) {
          db.prepare('DELETE FROM post_media WHERE post_id = ?').run(existing.id);
          mediaIds.forEach((mid, idx) => {
            if (db.prepare('SELECT id FROM media_assets WHERE id = ?').get(mid)) {
              db.prepare('INSERT INTO post_media (post_id, media_id, position) VALUES (?, ?, ?)').run(existing.id, mid, idx);
            }
          });
        }
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
      return { ok: true, type: action.type, message: `Postingan "${action.title || existing.id}" berhasil diperbarui.`, navigateTo: 'queue' };
    }

    case 'duplicate_post': {
      const src = db.prepare('SELECT * FROM posts WHERE id = ?').get(action.postId);
      if (!src) throw new Error('Postingan tidak ditemukan.');
      const newPostId = makeId('post');
      db.exec('BEGIN IMMEDIATE');
      try {
        db.prepare(`
          INSERT INTO posts (id, title, global_caption, first_comment, pillar, tags_json, is_demo, source_ref, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(newPostId, src.title ? `${src.title} (Salinan)` : 'Salinan Draft', src.global_caption, src.first_comment, src.pillar, src.tags_json, src.is_demo, src.source_ref, now, now);
        for (const m of db.prepare('SELECT media_id, position FROM post_media WHERE post_id = ?').all(src.id)) {
          db.prepare('INSERT INTO post_media (post_id, media_id, position) VALUES (?, ?, ?)').run(newPostId, m.media_id, m.position);
        }
        for (const t of db.prepare('SELECT * FROM post_targets WHERE post_id = ?').all(src.id)) {
          db.prepare(`
            INSERT INTO post_targets (id, post_id, channel_id, caption_override, title_override, first_comment_override, status, scheduled_at, idempotency_key, publish_mode, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, 'draft', NULL, ?, 'dry_run', ?, ?)
          `).run(makeId('tgt'), newPostId, t.channel_id, t.caption_override, t.title_override, t.first_comment_override, makeId('idem'), now, now);
        }
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
      return { ok: true, type: action.type, message: `Salinan "${src.title || src.id}" dibuat sebagai draft.`, navigateTo: 'queue' };
    }

    case 'delete_post': {
      const res = db.prepare('DELETE FROM posts WHERE id = ?').run(action.postId);
      if (!res.changes) throw new Error('Postingan sudah tidak ditemukan.');
      return { ok: true, type: action.type, message: 'Postingan beserta targetnya berhasil dihapus.', navigateTo: 'queue' };
    }

    case 'schedule_targets': {
      let updated = 0;
      const details = [];
      db.exec('BEGIN IMMEDIATE');
      try {
        for (const entry of action.entries) {
          const tgt = db.prepare('SELECT * FROM post_targets WHERE id = ?').get(entry.targetId);
          if (!tgt || tgt.status === 'published' || tgt.status === 'publishing') continue;
          const utcIso = parseToUtcIso(entry.scheduledLocal, config.tzOffsetMinutes);
          if (!utcIso) continue;
          db.prepare("UPDATE post_targets SET scheduled_at = ?, status = 'scheduled', last_error = '', updated_at = ? WHERE id = ?").run(utcIso, now, tgt.id);
          updated++;
          details.push(formatLocalLabel(utcIso, config.tzOffsetMinutes, config.tzLabel));
        }
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
      return {
        ok: updated > 0,
        type: action.type,
        message: `${updated} target berhasil dijadwalkan.`,
        details: details.slice(0, 10),
        navigateTo: 'calendar',
      };
    }

    case 'next_slot_targets': {
      let updated = 0;
      const details = [];
      db.exec('BEGIN IMMEDIATE');
      try {
        for (const id of action.targetIds) {
          const tgt = db.prepare('SELECT * FROM post_targets WHERE id = ?').get(id);
          if (!tgt || tgt.status === 'published' || tgt.status === 'publishing') continue;
          const slot = findNextAvailableSlot(db, tgt.channel_id, config.tzOffsetMinutes, nowUtcIso());
          if (!slot) continue;
          db.prepare("UPDATE post_targets SET scheduled_at = ?, status = 'scheduled', last_error = '', updated_at = ? WHERE id = ?").run(slot.utcIso, now, tgt.id);
          updated++;
          details.push(formatLocalLabel(slot.utcIso, config.tzOffsetMinutes, config.tzLabel));
        }
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
      return {
        ok: updated > 0,
        type: action.type,
        message: `${updated} target berhasil dijadwalkan ke slot kosong berikutnya.`,
        details: details.slice(0, 10),
        navigateTo: 'calendar',
      };
    }

    case 'unschedule_targets': {
      let updated = 0;
      db.exec('BEGIN IMMEDIATE');
      try {
        for (const id of action.targetIds) {
          const res = db.prepare("UPDATE post_targets SET status = 'draft', scheduled_at = NULL, last_error = '', updated_at = ? WHERE id = ? AND status NOT IN ('published', 'publishing')").run(now, id);
          if (res.changes) updated++;
        }
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
      return { ok: updated > 0, type: action.type, message: `${updated} target dikembalikan ke draft.`, navigateTo: 'queue' };
    }

    case 'publish_targets': {
      const results = [];
      for (const id of action.targetIds) {
        results.push(await processTarget(db, config, id, { env, fetchImpl, forceFromDraft: true }));
      }
      const okCount = results.filter((r) => r.ok).length;
      return {
        ok: okCount === results.length && results.length > 0,
        type: action.type,
        message: `${okCount}/${results.length} target berhasil diproses.`,
        details: results.map((r) => r.message || r.error || r.reason),
        navigateTo: 'queue',
      };
    }

    case 'retry_targets': {
      const results = [];
      for (const id of action.targetIds) {
        const tgt = db.prepare('SELECT * FROM post_targets WHERE id = ?').get(id);
        if (!tgt || tgt.status !== 'failed') continue;
        const newAt = nowUtcIso();
        db.prepare("UPDATE post_targets SET status = 'scheduled', scheduled_at = ?, last_error = '', updated_at = ? WHERE id = ?").run(newAt, newAt, tgt.id);
        results.push(await processTarget(db, config, tgt.id, { env, fetchImpl }));
      }
      const okCount = results.filter((r) => r.ok).length;
      return {
        ok: okCount === results.length && results.length > 0,
        type: action.type,
        message: `${okCount}/${results.length} target gagal berhasil dicoba ulang.`,
        details: results.map((r) => r.message || r.error || r.reason),
        navigateTo: 'queue',
      };
    }

    case 'scheduler_tick': {
      const results = await runDueTick(db, config, { env, fetchImpl });
      const okCount = results.filter((r) => r.ok).length;
      return {
        ok: results.every((r) => r.ok),
        type: action.type,
        message: results.length
          ? `${okCount}/${results.length} target jatuh tempo selesai diproses.`
          : 'Tidak ada target jatuh tempo saat ini.',
        details: results.map((r) => r.message || r.error || r.reason),
        navigateTo: 'queue',
      };
    }

    case 'delete_target': {
      let deleted = 0;
      db.exec('BEGIN IMMEDIATE');
      try {
        for (const id of action.targetIds) {
          const tgt = db.prepare('SELECT * FROM post_targets WHERE id = ?').get(id);
          if (!tgt) continue;
          db.prepare('DELETE FROM post_targets WHERE id = ?').run(tgt.id);
          const left = db.prepare('SELECT COUNT(*) AS c FROM post_targets WHERE post_id = ?').get(tgt.post_id).c;
          if (left === 0) db.prepare('DELETE FROM posts WHERE id = ?').run(tgt.post_id);
          deleted++;
        }
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
      return { ok: deleted > 0, type: action.type, message: `${deleted} target berhasil dihapus.`, navigateTo: 'queue' };
    }

    case 'update_metrics': {
      if (!db.prepare('SELECT id FROM post_targets WHERE id = ?').get(action.targetId)) {
        throw new Error('Target tidak ditemukan.');
      }
      db.prepare(`
        INSERT INTO post_metrics (target_id, views, likes, comments, saves, shares, notes, recorded_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(target_id) DO UPDATE SET
          views=excluded.views, likes=excluded.likes, comments=excluded.comments,
          saves=excluded.saves, shares=excluded.shares, notes=excluded.notes, recorded_at=excluded.recorded_at
      `).run(action.targetId, action.views, action.likes, action.comments, action.saves, action.shares, action.notes || '', now);
      return { ok: true, type: action.type, message: 'Metrik performa berhasil disimpan.', navigateTo: 'analytics' };
    }

    case 'create_channel': {
      const spec = getPlatform(action.platform);
      if (!spec) throw new Error('Platform tidak valid.');
      const connMode = ['dry_run', 'webhook'].includes(action.connectionMode) ? action.connectionMode : 'dry_run';
      if (connMode === 'webhook' && action.webhookUrl) {
        const chk = validateWebhookUrl(action.webhookUrl, { allowLocal: config.allowLocalWebhooks });
        if (!chk.ok) throw new Error(chk.error);
      }
      const id = makeId('ch');
      const maxOrder = db.prepare('SELECT COALESCE(MAX(sort_order), -1) AS m FROM channels').get().m;
      db.prepare(`
        INSERT INTO channels (id, platform, name, handle, brand_group, connection_mode, env_token_key, account_external_id, webhook_url, daily_cap, active, sort_order, notes, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, '', '', ?, ?, 1, ?, ?, ?, ?)
      `).run(id, spec.id, action.name, action.handle || '', action.brandGroup || 'Utama', connMode, action.webhookUrl || '', action.dailyCap || 3, Number(maxOrder) + 1, action.notes || '', now, now);
      return { ok: true, type: action.type, message: `Channel "${action.name}" berhasil ditambahkan.`, navigateTo: 'accounts' };
    }

    case 'update_channel': {
      const existing = db.prepare('SELECT * FROM channels WHERE id = ?').get(action.channelId);
      if (!existing) throw new Error('Channel tidak ditemukan.');
      if (existing.env_token_key === 'META_OAUTH' && action.connectionMode !== existing.connection_mode) {
        throw new Error('Gunakan Hubungkan Meta untuk mengubah koneksi OAuth.');
      }
      db.prepare(`
        UPDATE channels
        SET name = ?, handle = ?, brand_group = ?, connection_mode = ?, daily_cap = ?, active = ?, notes = ?, updated_at = ?
        WHERE id = ?
      `).run(action.name, action.handle, action.brandGroup, action.connectionMode, action.dailyCap, action.active ? 1 : 0, action.notes, now, existing.id);
      return { ok: true, type: action.type, message: `Channel "${action.name}" berhasil diperbarui.`, navigateTo: 'accounts' };
    }

    case 'delete_channel': {
      const res = db.prepare('DELETE FROM channels WHERE id = ?').run(action.channelId);
      if (!res.changes) throw new Error('Channel tidak ditemukan.');
      db.prepare('DELETE FROM meta_vault WHERE slot = ?').run('channel:' + action.channelId);
      return { ok: true, type: action.type, message: 'Channel berhasil dihapus.', navigateTo: 'accounts' };
    }

    case 'add_slot': {
      const ch = db.prepare('SELECT id, name FROM channels WHERE id = ?').get(action.channelId);
      if (!ch) throw new Error('Channel tidak ditemukan.');
      try {
        db.prepare('INSERT INTO slot_rules (id, channel_id, day_of_week, time_hhmm, label, enabled) VALUES (?, ?, ?, ?, ?, 1)').run(
          makeId('sl'), ch.id, action.dayOfWeek, action.timeHhmm, action.label || ''
        );
      } catch (err) {
        if (String(err.message).includes('UNIQUE')) {
          throw new Error(`Slot ${DAY_NAMES[action.dayOfWeek]} ${action.timeHhmm} sudah ada di ${ch.name}.`);
        }
        throw err;
      }
      return { ok: true, type: action.type, message: `Slot ${DAY_NAMES[action.dayOfWeek]} ${action.timeHhmm} ditambahkan ke ${ch.name}.`, navigateTo: 'accounts' };
    }

    case 'delete_slot': {
      const res = db.prepare('DELETE FROM slot_rules WHERE id = ?').run(action.slotId);
      if (!res.changes) throw new Error('Slot sudah tidak ditemukan.');
      return { ok: true, type: action.type, message: 'Slot jadwal berhasil dihapus.', navigateTo: 'accounts' };
    }

    case 'import_bundle': {
      const bundle = readSafeBundle(db, config, action.relFolder);
      const channels = (action.channelIds || [])
        .map((cid) => db.prepare('SELECT * FROM channels WHERE id = ?').get(cid))
        .filter(Boolean);
      if (!channels.length) throw new Error('Channel tujuan impor tidak ditemukan.');
      const postId = makeId('post');
      db.exec('BEGIN IMMEDIATE');
      try {
        db.prepare(`
          INSERT INTO posts (id, title, global_caption, first_comment, pillar, tags_json, is_demo, source_ref, created_at, updated_at)
          VALUES (?, ?, ?, '', 'Siap Upload', '["siap-upload"]', 0, ?, ?, ?)
        `).run(postId, bundle.title, bundle.caption, bundle.sourceRef, now, now);
        bundle.media.forEach((m, idx) => {
          db.prepare('INSERT INTO post_media (post_id, media_id, position) VALUES (?, ?, ?)').run(postId, m.id, idx);
        });
        for (const ch of channels) {
          let scheduledAt = null;
          let status = 'draft';
          if (action.mode === 'schedule') {
            scheduledAt = parseToUtcIso(action.scheduledLocal, config.tzOffsetMinutes);
            if (scheduledAt) status = 'scheduled';
          } else if (action.mode === 'next_slot') {
            const slot = findNextAvailableSlot(db, ch.id, config.tzOffsetMinutes, nowUtcIso());
            if (slot) {
              scheduledAt = slot.utcIso;
              status = 'scheduled';
            }
          }
          db.prepare(`
            INSERT INTO post_targets (id, post_id, channel_id, status, scheduled_at, idempotency_key, publish_mode, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, 'dry_run', ?, ?)
          `).run(makeId('tgt'), postId, ch.id, status, scheduledAt, makeId('idem'), now, now);
        }
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
      return {
        ok: true,
        type: action.type,
        message: `Paket "${bundle.title}" diimpor (${bundle.media.length} media) ke ${channels.length} channel.`,
        details: bundle.skipped?.length ? [`Dilewati: ${bundle.skipped.join(', ')}`] : undefined,
        navigateTo: action.mode === 'draft' ? 'queue' : 'calendar',
      };
    }

    case 'delete_media': {
      const out = deleteMediaAsset(db, config, action.mediaId);
      if (!out.found) throw new Error('Media tidak ditemukan.');
      if (out.blocked) throw new Error(out.error);
      return { ok: true, type: action.type, message: 'Aset media berhasil dihapus.', navigateTo: 'media' };
    }

    case 'load_demo': {
      const out = loadDemoDrafts(db, config);
      return {
        ok: true,
        type: action.type,
        message: out.alreadyLoaded
          ? 'Postingan contoh sudah dimuat sebelumnya.'
          : `${out.created} postingan contoh berhasil dimuat.`,
        navigateTo: 'calendar',
      };
    }

    case 'delete_demo': {
      const out = db.prepare('DELETE FROM posts WHERE is_demo = 1').run();
      return { ok: true, type: action.type, message: `${out.changes} postingan contoh berhasil dihapus.`, navigateTo: 'queue' };
    }

    default:
      throw new Error(`Tipe aksi tidak dikenali: ${action.type}`);
  }
}

async function executeActionBundle(db, config, env, fetchImpl, storedRow) {
  const actions = JSON.parse(storedRow.actions_json || '[]');
  const results = [];
  for (const action of actions) {
    try {
      results.push(await executeSingleAction(db, config, env, fetchImpl, action));
    } catch (err) {
      results.push({ ok: false, type: action.type, message: String(err?.message || err || 'Gagal menjalankan aksi.') });
    }
  }
  const okCount = results.filter((r) => r.ok).length;
  const status = okCount === results.length ? 'executed' : okCount > 0 ? 'partial' : 'failed';
  const summary =
    results.length === 1
      ? results[0].message
      : `${okCount}/${results.length} aksi berhasil dijalankan.`;
  return { status, summary, results };
}

module.exports = {
  buildWorkspaceSnapshot,
  prepareActions,
  preparePlanShortcut,
  executeActionBundle,
};
