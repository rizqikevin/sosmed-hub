'use strict';

const crypto = require('node:crypto');
const { makeId } = require('./db');
const { nowUtcIso } = require('./config');
const { getTelegramConfig, escapeHtml, notifyTelegram } = require('./telegram');

const DEFAULT_GRAPH_VERSION = 'v27.0';
const THREADS_GRAPH_BASE = 'https://graph.threads.net/v1.0';
const THREADS_MAX_REPLY_LEN = 500;
const SUPPORTED_PLATFORMS = ['instagram', 'facebook', 'threads'];
const RULE_PLATFORMS = ['all', 'ig_fb', 'instagram', 'facebook', 'threads'];
const MATCH_MODES = ['word', 'contains', 'exact', 'starts_with'];
const BOUNDARY_CHARS = `[\\s,.!?;:'"()\\-/@#]`;

function rulePlatformMatches(rulePlatform, targetPlatform) {
  if (rulePlatform === 'all') return true;
  if (rulePlatform === 'ig_fb') {
    return targetPlatform === 'instagram' || targetPlatform === 'facebook';
  }
  return rulePlatform === targetPlatform;
}

function redact(text, secret) {
  let out = String(text || '');
  if (secret && secret.length > 4) {
    out = out.split(secret).join('[REDACTED]');
  }
  return out.slice(0, 500);
}

function migrateRulesTableForThreads(db) {
  const row = db
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'auto_reply_rules'")
    .get();
  if (!row || !row.sql || (row.sql.includes("'threads'") && row.sql.includes("'ig_fb'"))) return;
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec(`
      CREATE TABLE auto_reply_rules_new (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        platform TEXT NOT NULL DEFAULT 'all' CHECK (platform IN ('all', 'ig_fb', 'instagram', 'facebook', 'threads')),
        channel_id TEXT NOT NULL DEFAULT '',
        target_media_id TEXT NOT NULL DEFAULT '',
        keywords_json TEXT NOT NULL DEFAULT '[]',
        match_mode TEXT NOT NULL DEFAULT 'word' CHECK (match_mode IN ('word', 'contains', 'exact', 'starts_with')),
        top_level_only INTEGER NOT NULL DEFAULT 1 CHECK (top_level_only IN (0, 1)),
        reply_comment_enabled INTEGER NOT NULL DEFAULT 1 CHECK (reply_comment_enabled IN (0, 1)),
        reply_comment_text TEXT NOT NULL DEFAULT '',
        dm_enabled INTEGER NOT NULL DEFAULT 1 CHECK (dm_enabled IN (0, 1)),
        dm_text TEXT NOT NULL DEFAULT '',
        dm_link_url TEXT NOT NULL DEFAULT '',
        cooldown_minutes INTEGER NOT NULL DEFAULT 60 CHECK (cooldown_minutes >= 0 AND cooldown_minutes <= 10080),
        priority INTEGER NOT NULL DEFAULT 0,
        enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
        hit_count INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      INSERT INTO auto_reply_rules_new (
        id, name, platform, channel_id, target_media_id, keywords_json, match_mode,
        top_level_only, reply_comment_enabled, reply_comment_text, dm_enabled, dm_text,
        dm_link_url, cooldown_minutes, priority, enabled, hit_count, created_at, updated_at
      )
      SELECT
        id, name, platform, channel_id, target_media_id, keywords_json, match_mode,
        top_level_only, reply_comment_enabled, reply_comment_text, dm_enabled, dm_text,
        dm_link_url, cooldown_minutes, priority, enabled, hit_count, created_at, updated_at
      FROM auto_reply_rules;
      DROP TABLE auto_reply_rules;
      ALTER TABLE auto_reply_rules_new RENAME TO auto_reply_rules;
      CREATE INDEX IF NOT EXISTS idx_auto_rules_enabled ON auto_reply_rules(enabled, priority DESC, created_at ASC);
    `);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

function ensureAutomationTables(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS auto_reply_rules (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      platform TEXT NOT NULL DEFAULT 'all' CHECK (platform IN ('all', 'ig_fb', 'instagram', 'facebook', 'threads')),
      channel_id TEXT NOT NULL DEFAULT '',
      target_media_id TEXT NOT NULL DEFAULT '',
      keywords_json TEXT NOT NULL DEFAULT '[]',
      match_mode TEXT NOT NULL DEFAULT 'word' CHECK (match_mode IN ('word', 'contains', 'exact', 'starts_with')),
      top_level_only INTEGER NOT NULL DEFAULT 1 CHECK (top_level_only IN (0, 1)),
      reply_comment_enabled INTEGER NOT NULL DEFAULT 1 CHECK (reply_comment_enabled IN (0, 1)),
      reply_comment_text TEXT NOT NULL DEFAULT '',
      dm_enabled INTEGER NOT NULL DEFAULT 1 CHECK (dm_enabled IN (0, 1)),
      dm_text TEXT NOT NULL DEFAULT '',
      dm_link_url TEXT NOT NULL DEFAULT '',
      cooldown_minutes INTEGER NOT NULL DEFAULT 60 CHECK (cooldown_minutes >= 0 AND cooldown_minutes <= 10080),
      priority INTEGER NOT NULL DEFAULT 0,
      enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
      hit_count INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_auto_rules_enabled ON auto_reply_rules(enabled, priority DESC, created_at ASC);

    CREATE TABLE IF NOT EXISTS auto_reply_logs (
      id TEXT PRIMARY KEY,
      rule_id TEXT,
      rule_name TEXT NOT NULL DEFAULT '',
      channel_id TEXT,
      platform TEXT NOT NULL,
      event_key TEXT NOT NULL UNIQUE,
      comment_id TEXT NOT NULL DEFAULT '',
      media_id TEXT NOT NULL DEFAULT '',
      commenter_id TEXT NOT NULL DEFAULT '',
      commenter_name TEXT NOT NULL DEFAULT '',
      comment_text TEXT NOT NULL DEFAULT '',
      matched_keyword TEXT NOT NULL DEFAULT '',
      mode TEXT NOT NULL DEFAULT 'dry_run' CHECK (mode IN ('dry_run', 'live')),
      source TEXT NOT NULL DEFAULT 'webhook' CHECK (source IN ('webhook', 'simulator')),
      comment_reply_status TEXT NOT NULL DEFAULT 'skipped' CHECK (comment_reply_status IN ('skipped', 'simulated', 'sent', 'failed')),
      comment_reply_text TEXT NOT NULL DEFAULT '',
      comment_reply_id TEXT NOT NULL DEFAULT '',
      comment_reply_error TEXT NOT NULL DEFAULT '',
      dm_status TEXT NOT NULL DEFAULT 'skipped' CHECK (dm_status IN ('skipped', 'simulated', 'sent', 'failed')),
      dm_text TEXT NOT NULL DEFAULT '',
      dm_message_id TEXT NOT NULL DEFAULT '',
      dm_error TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_auto_logs_created ON auto_reply_logs(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_auto_logs_cooldown ON auto_reply_logs(rule_id, commenter_id, created_at DESC);
  `);
  migrateRulesTableForThreads(db);
}

function normalizeText(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeKeywords(input) {
  const rawList = Array.isArray(input) ? input : String(input || '').split(/[\n,;]+/);
  const seen = new Set();
  const out = [];
  for (const item of rawList) {
    const clean = normalizeText(item);
    if (!clean || clean.length > 80 || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
    if (out.length >= 30) break;
  }
  return out;
}

function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function stripOuterPunctuation(str) {
  return normalizeText(str).replace(/^[\s,.!?;:'"()\-/@#]+|[\s,.!?;:'"()\-/@#]+$/g, '');
}

function matchKeyword(text, keyword, matchMode = 'word') {
  const normalized = normalizeText(text);
  const kw = normalizeText(keyword);
  if (!normalized || !kw) return false;
  if (matchMode === 'exact') {
    return stripOuterPunctuation(normalized) === stripOuterPunctuation(kw);
  }
  if (matchMode === 'starts_with') {
    return normalized.startsWith(kw);
  }
  if (matchMode === 'contains') {
    return normalized.includes(kw);
  }
  // Safe literal word-boundary matching (no ReDoS)
  const pattern = new RegExp(`(?:^|${BOUNDARY_CHARS})${escapeRegExp(kw)}(?:$|${BOUNDARY_CHARS})`, 'i');
  return pattern.test(normalized);
}

function parseKeywordsJson(raw) {
  try {
    const parsed = JSON.parse(raw || '[]');
    return Array.isArray(parsed) ? parsed.filter((k) => typeof k === 'string' && k.trim()) : [];
  } catch {
    return [];
  }
}

function formatRule(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    platform: row.platform,
    channelId: row.channel_id || '',
    targetMediaId: row.target_media_id || '',
    keywords: parseKeywordsJson(row.keywords_json),
    matchMode: row.match_mode || 'word',
    topLevelOnly: Boolean(row.top_level_only),
    replyCommentEnabled: Boolean(row.reply_comment_enabled),
    replyCommentText: row.reply_comment_text || '',
    dmEnabled: Boolean(row.dm_enabled),
    dmText: row.dm_text || '',
    dmLinkUrl: row.dm_link_url || '',
    cooldownMinutes: Number(row.cooldown_minutes || 0),
    priority: Number(row.priority || 0),
    enabled: Boolean(row.enabled),
    hitCount: Number(row.hit_count || 0),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function formatLog(row) {
  if (!row) return null;
  return {
    id: row.id,
    ruleId: row.rule_id || null,
    ruleName: row.rule_name || '',
    channelId: row.channel_id || null,
    platform: row.platform,
    commentId: row.comment_id || '',
    mediaId: row.media_id || '',
    commenterId: row.commenter_id || '',
    commenterName: row.commenter_name || '',
    commentText: row.comment_text || '',
    matchedKeyword: row.matched_keyword || '',
    mode: row.mode,
    source: row.source,
    commentReplyStatus: row.comment_reply_status,
    commentReplyText: row.comment_reply_text || '',
    commentReplyId: row.comment_reply_id || '',
    commentReplyError: row.comment_reply_error || '',
    dmStatus: row.dm_status,
    dmText: row.dm_text || '',
    dmMessageId: row.dm_message_id || '',
    dmError: row.dm_error || '',
    createdAt: row.created_at,
  };
}

function isValidHttpUrl(url) {
  const clean = String(url || '').trim();
  if (!clean) return true;
  try {
    const parsed = new URL(clean);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

function pickVariant(text) {
  const lines = String(text || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length === 0) return '';
  if (lines.length === 1) return lines[0];
  return lines[Math.floor(Math.random() * lines.length)];
}

function renderTemplate(template, { name = '', username = '', keyword = '', linkUrl = '' } = {}) {
  const cleanUsername = String(username || '').replace(/^@+/, '').trim();
  const displayName = String(name || '').trim() || (cleanUsername ? `@${cleanUsername}` : 'Kak');
  const fallbackUser = cleanUsername || String(name || '').trim() || 'Kak';
  let out = String(template || '')
    .replace(/\{name\}/gi, displayName)
    .replace(/\{username\}/gi, fallbackUser)
    .replace(/\{keyword\}/gi, String(keyword || '').trim());
  const link = String(linkUrl || '').trim();
  if (link) {
    if (/\{link\}/i.test(out)) {
      out = out.replace(/\{link\}/gi, link);
    } else if (!out.includes(link)) {
      out = `${out.trim()}\n\n${link}`.trim();
    }
  } else if (/\{link\}/i.test(out)) {
    out = out
      .replace(/^[ \t]*\{link\}[ \t]*(?:\r?\n|$)/gim, '')
      .replace(/[ \t]*\{link\}[ \t]*/gi, (match, offset, str) => {
        const prev = offset > 0 ? str[offset - 1] : '';
        const next = offset + match.length < str.length ? str[offset + match.length] : '';
        if (prev && next && prev !== '\n' && next !== '\n' && !/^[,.;:!?)\]]/.test(next)) {
          return ' ';
        }
        return '';
      })
      .replace(/[ \t]+\r?\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n');
  }
  return out.trim();
}

function getWebhookVerifyToken(env = process.env) {
  return String(env.META_WEBHOOK_VERIFY_TOKEN || '').trim();
}

function getWebhookAppSecret(env = process.env, meta = null) {
  const explicit = String(env.META_WEBHOOK_APP_SECRET || '').trim();
  if (explicit) return explicit;
  const fromMeta =
    typeof meta?.getAppSecret === 'function' ? String(meta.getAppSecret('facebook') || '').trim() : '';
  if (fromMeta) return fromMeta;
  return String(env.META_APP_SECRET || '').trim();
}

function getThreadsWebhookVerifyToken(env = process.env) {
  const explicit = String(env.THREADS_WEBHOOK_VERIFY_TOKEN || '').trim();
  if (explicit) return explicit;
  return getWebhookVerifyToken(env);
}

function getThreadsWebhookAppSecret(env = process.env, meta = null) {
  const explicit = String(env.THREADS_WEBHOOK_APP_SECRET || '').trim();
  if (explicit) return explicit;
  const fromMeta =
    typeof meta?.getAppSecret === 'function' ? String(meta.getAppSecret('threads') || '').trim() : '';
  if (fromMeta) return fromMeta;
  return String(env.THREADS_APP_SECRET || '').trim();
}

function verifyWebhookChallenge(query, verifyToken) {
  const expected = String(verifyToken || '').trim();
  if (!expected) {
    return { ok: false, status: 503, error: 'META_WEBHOOK_VERIFY_TOKEN belum dikonfigurasi.' };
  }
  const mode = String(query.get('hub.mode') || '');
  const token = String(query.get('hub.verify_token') || '');
  const challenge = String(query.get('hub.challenge') || '');
  if (mode !== 'subscribe' || !token || !challenge || challenge.length > 256) {
    return { ok: false, status: 403, error: 'Verifikasi webhook Meta ditolak.' };
  }
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(token, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return { ok: false, status: 403, error: 'Verify token webhook Meta tidak cocok.' };
  }
  return { ok: true, status: 200, challenge };
}

function verifyMetaSignature(rawBody, signatureHeader, secret) {
  const key = String(secret || '').trim();
  if (!key) {
    return { ok: false, status: 503, error: 'App Secret Meta untuk verifikasi webhook belum dikonfigurasi.' };
  }
  const header = String(signatureHeader || '').trim();
  if (!header.startsWith('sha256=')) {
    return { ok: false, status: 401, error: 'Signature X-Hub-Signature-256 tidak ditemukan.' };
  }
  const providedHex = header.slice('sha256='.length).trim().toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(providedHex)) {
    return { ok: false, status: 401, error: 'Format X-Hub-Signature-256 tidak valid.' };
  }
  const bodyBuf = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(String(rawBody || ''), 'utf8');
  const expectedHex = crypto.createHmac('sha256', key).update(bodyBuf).digest('hex');
  const a = Buffer.from(expectedHex, 'hex');
  const b = Buffer.from(providedHex, 'hex');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return { ok: false, status: 401, error: 'Signature webhook Meta tidak valid.' };
  }
  return { ok: true };
}

function parseMetaWebhookEvents(payload) {
  const events = [];
  if (!payload || typeof payload !== 'object') return events;
  const objType = String(payload.object || '').toLowerCase();
  const entries = Array.isArray(payload.entry) ? payload.entry : [];

  for (const entry of entries) {
    const accountId = String(entry?.id || '').trim();
    const changes = Array.isArray(entry?.changes) ? entry.changes : [];

    for (const change of changes) {
      const field = String(change?.field || '').toLowerCase();
      const val = change?.value;
      if (!val || typeof val !== 'object') continue;

      if (objType === 'instagram' && (field === 'comments' || field === 'live_comments')) {
        const commentId = String(val.id || '').trim();
        const text = String(val.text || '').trim();
        if (!commentId || !text) continue;
        const fromId = String(val.from?.id || '').trim();
        const fromUsername = String(val.from?.username || '').trim();
        const mediaId = String(val.media?.id || '').trim();
        const parentId = String(val.parent_id || '').trim();
        events.push({
          platform: 'instagram',
          accountId,
          eventKey: `ig:${commentId}`,
          commentId,
          mediaId,
          commenterId: fromId,
          commenterUsername: fromUsername,
          commenterName: fromUsername ? `@${fromUsername}` : '',
          text,
          isNestedReply: Boolean(parentId),
        });
      }

      if (objType === 'page' && field === 'feed') {
        const item = String(val.item || '').toLowerCase();
        const verb = String(val.verb || '').toLowerCase();
        if (item !== 'comment' || (verb && verb !== 'add')) continue;
        const commentId = String(val.comment_id || val.id || '').trim();
        const text = String(val.message || '').trim();
        if (!commentId || !text) continue;
        const fromId = String(val.from?.id || '').trim();
        const fromName = String(val.from?.name || '').trim();
        const mediaId = String(val.post_id || val.post?.id || '').trim();
        const parentId = String(val.parent_id || '').trim();
        // On FB feed webhooks, top-level comments often set parent_id equal to post_id.
        const isNestedReply = Boolean(parentId && (!mediaId || parentId !== mediaId));
        events.push({
          platform: 'facebook',
          accountId,
          eventKey: `fb:${commentId}`,
          commentId,
          mediaId,
          commenterId: fromId,
          commenterUsername: '',
          commenterName: fromName,
          text,
          isNestedReply,
        });
      }
    }
  }
  return events;
}

function parseThreadsWebhookEvents(payload) {
  const events = [];
  if (!payload || typeof payload !== 'object') return events;
  const topic = String(payload.topic || '').toLowerCase().trim();
  if (topic !== 'moderate' && topic !== 'interaction') return events;
  const targetId = String(payload.target_id || '').trim();
  const valuesContainer = payload.values;
  const items = [];
  if (Array.isArray(valuesContainer)) {
    for (const item of valuesContainer) {
      if (item && typeof item === 'object') {
        items.push({ field: String(item.field || payload.field || '').toLowerCase().trim(), value: item.value || item });
      }
    }
  } else if (valuesContainer && typeof valuesContainer === 'object') {
    const explicitField = String(valuesContainer.field || payload.field || '').toLowerCase().trim();
    if (valuesContainer.value && typeof valuesContainer.value === 'object') {
      items.push({ field: explicitField, value: valuesContainer.value });
    }
  }

  for (const { field, value: val } of items) {
    if (!val || typeof val !== 'object') continue;
    // Ignore deletions and explicit self-publish webhooks
    if (val.deleted_at || field === 'delete' || field === 'publish') continue;
    if (topic === 'moderate' && field && field !== 'replies') continue;
    if (topic === 'interaction' && field && field !== 'mentions') continue;

    const replyId = String(val.id || '').trim();
    const text = String(val.text || '').trim();
    if (!replyId || !text) continue;

    const username = String(val.username || '').replace(/^@+/, '').trim();
    const ownerId = String(val.owner?.owner_id || val.owner?.id || val.from?.id || '').trim();
    const rootPostId = String(val.root_post?.id || '').trim();
    const repliedToId = String(val.replied_to?.id || '').trim();
    const isMention = topic === 'interaction' || field === 'mentions';

    // For replies, target_id is the parent media ID (NOT user ID).
    // For mentions, target_id is the mentioned user's app-scoped ID.
    const accountId = isMention
      ? targetId
      : String(val.root_post?.owner?.id || val.root_post?.owner_id || '').trim();
    const mediaId = isMention ? replyId : (rootPostId || targetId);
    const isNestedReply = isMention
      ? Boolean(val.is_reply && repliedToId && rootPostId && repliedToId !== rootPostId)
      : Boolean(
          repliedToId && (
            (rootPostId && repliedToId !== rootPostId) ||
            (!rootPostId && targetId && repliedToId !== targetId)
          )
        );
    const commenterId = ownerId || (username ? `th_u:${username.toLowerCase()}` : '');

    events.push({
      platform: 'threads',
      webhookKind: isMention ? 'mention' : 'reply',
      accountId,
      ownerId,
      eventKey: `th:${replyId}`,
      commentId: replyId,
      mediaId,
      commenterId,
      commenterUsername: username,
      commenterName: username ? `@${username}` : '',
      text,
      isNestedReply,
    });
  }
  return events;
}

function resolveChannelForEvent(db, event) {
  if (event.channelId) {
    return db.prepare('SELECT * FROM channels WHERE id = ?').get(event.channelId) || null;
  }
  if (event.accountId) {
    const exact = db
      .prepare('SELECT * FROM channels WHERE platform = ? AND account_external_id = ? AND active = 1 ORDER BY sort_order ASC LIMIT 1')
      .get(event.platform, event.accountId);
    if (exact) return exact;
  }
  return (
    db
      .prepare('SELECT * FROM channels WHERE platform = ? AND active = 1 ORDER BY sort_order ASC, created_at ASC LIMIT 1')
      .get(event.platform) || null
  );
}

async function resolveChannelToken(channel, config, env = process.env) {
  if (!channel) return '';
  if (channel.env_token_key === 'META_OAUTH') {
    if (typeof config.meta?.token === 'function') {
      return await config.meta.token(channel);
    }
    return '';
  }
  const key = String(channel.env_token_key || '').trim();
  if (key && /^[A-Z0-9_]+$/i.test(key) && env[key]) {
    return String(env[key]);
  }
  if (channel.platform === 'instagram' && env.IG_ACCESS_TOKEN) return String(env.IG_ACCESS_TOKEN);
  if (channel.platform === 'facebook' && env.FB_PAGE_ACCESS_TOKEN) return String(env.FB_PAGE_ACCESS_TOKEN);
  if (channel.platform === 'threads' && env.THREADS_ACCESS_TOKEN) return String(env.THREADS_ACCESS_TOKEN);
  return '';
}

function findMatchingRule(db, event, channel) {
  const rules = db
    .prepare('SELECT * FROM auto_reply_rules WHERE enabled = 1 ORDER BY priority DESC, created_at ASC')
    .all();
  for (const rule of rules) {
    if (!rulePlatformMatches(rule.platform, event.platform)) continue;
    if (rule.channel_id && (!channel || rule.channel_id !== channel.id)) continue;
    if (rule.target_media_id && rule.target_media_id.trim() !== String(event.mediaId || '').trim()) continue;
    if (rule.top_level_only && event.isNestedReply) continue;
    const keywords = parseKeywordsJson(rule.keywords_json);
    for (const kw of keywords) {
      if (matchKeyword(event.text, kw, rule.match_mode || 'word')) {
        return { rule, keyword: kw };
      }
    }
  }
  return null;
}

function isOnCooldown(db, rule, commenterId, nowMs = Date.now()) {
  const cooldownMin = Number(rule.cooldown_minutes || 0);
  if (cooldownMin <= 0 || !commenterId) return false;
  const cutoffIso = new Date(nowMs - cooldownMin * 60_000).toISOString();
  const row = db
    .prepare(
      `SELECT 1 FROM auto_reply_logs
       WHERE rule_id = ? AND commenter_id = ? AND source = 'webhook'
         AND (comment_reply_status IN ('sent', 'simulated') OR dm_status IN ('sent', 'simulated'))
         AND created_at >= ?
       LIMIT 1`
    )
    .get(rule.id, commenterId, cutoffIso);
  return Boolean(row);
}

async function sendMetaCommentReply({ platform, commentId, message, token, graphVersion, fetchImpl }) {
  const ver = /^v\d+\.\d+$/.test(String(graphVersion || '')) ? graphVersion : DEFAULT_GRAPH_VERSION;
  const edge = platform === 'instagram' ? 'replies' : 'comments';
  const endpoint = `https://graph.facebook.com/${ver}/${encodeURIComponent(commentId)}/${edge}`;
  const res = await fetchImpl(endpoint, {
    method: 'POST',
    signal: AbortSignal.timeout(15000),
    body: new URLSearchParams({ message, access_token: token }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.error) {
    return {
      ok: false,
      error: redact(data?.error?.message || `HTTP ${res.status}`, token),
    };
  }
  return { ok: true, id: String(data.id || '') };
}

async function sendMetaPrivateReply({ accountId, commentId, message, token, graphVersion, fetchImpl }) {
  const ver = /^v\d+\.\d+$/.test(String(graphVersion || '')) ? graphVersion : DEFAULT_GRAPH_VERSION;
  const targetAccountId = String(accountId || '').trim();
  if (!targetAccountId) {
    return { ok: false, error: 'Account/Page ID belum diisi untuk mengirim Private Reply/DM.' };
  }
  const endpoint = `https://graph.facebook.com/${ver}/${encodeURIComponent(targetAccountId)}/messages`;
  const res = await fetchImpl(endpoint, {
    method: 'POST',
    signal: AbortSignal.timeout(15000),
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      recipient: { comment_id: String(commentId) },
      message: { text: String(message) },
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.error) {
    return {
      ok: false,
      error: redact(data?.error?.message || `HTTP ${res.status}`, token),
    };
  }
  return { ok: true, id: String(data.message_id || data.id || '') };
}

function formatThreadsApiError(step, status, data, token) {
  const err = data?.error && typeof data.error === 'object' ? data.error : null;
  const message = err?.message || `HTTP ${status}`;
  const metaParts = [];
  if (status) metaParts.push(`HTTP ${status}`);
  if (err?.code !== undefined && err?.code !== null && err?.code !== '') {
    metaParts.push(`code ${err.code}`);
  }
  if (err?.error_subcode !== undefined && err?.error_subcode !== null && err?.error_subcode !== '') {
    metaParts.push(`subcode ${err.error_subcode}`);
  }
  const detail = err?.error_user_msg ? ` — ${err.error_user_msg}` : '';
  const suffix = metaParts.length ? ` (${metaParts.join(', ')})` : '';
  return redact(`[${step}] ${message}${detail}${suffix}`, token);
}

function isThreadsNotReadyError(data) {
  const err = data?.error;
  if (!err || typeof err !== 'object') return false;
  const code = Number(err.code);
  const subcode = Number(err.error_subcode);
  const msg = String(err.message || '').toLowerCase();
  const userMsg = String(err.error_user_msg || '').toLowerCase();
  return (
    subcode === 4279009 ||
    (code === 24 && (msg.includes('does not exist') || userMsg.includes('not found')))
  );
}

function defaultSleep(ms) {
  return ms > 0 ? new Promise((resolve) => setTimeout(resolve, ms)) : Promise.resolve();
}

async function sendThreadsReply({
  accountId,
  commentId,
  message,
  token,
  fetchImpl,
  sleepImpl = defaultSleep,
  initialPublishDelayMs = 2000,
  retryDelayMs = 3000,
  maxPublishAttempts = 3,
}) {
  const userId = String(accountId || '').trim();
  if (!userId) {
    return { ok: false, error: 'Threads User ID belum diisi pada pengaturan channel.' };
  }
  const cleanMsg = String(message || '').trim();
  if (!cleanMsg) {
    return { ok: false, error: 'Teks balasan Threads kosong.' };
  }
  if (cleanMsg.length > THREADS_MAX_REPLY_LEN) {
    return {
      ok: false,
      error: `Teks balasan Threads melebihi batas ${THREADS_MAX_REPLY_LEN} karakter (${cleanMsg.length}).`,
    };
  }
  const createEndpoint = `${THREADS_GRAPH_BASE}/${encodeURIComponent(userId)}/threads`;
  const createRes = await fetchImpl(createEndpoint, {
    method: 'POST',
    signal: AbortSignal.timeout(15000),
    body: new URLSearchParams({
      media_type: 'TEXT',
      text: cleanMsg,
      reply_to_id: String(commentId),
      access_token: token,
    }),
  });
  const createData = await createRes.json().catch(() => ({}));
  if (!createRes.ok || createData.error || !createData.id) {
    return {
      ok: false,
      error: formatThreadsApiError('create', createRes.status, createData, token),
    };
  }

  const creationId = String(createData.id);
  const publishEndpoint = `${THREADS_GRAPH_BASE}/${encodeURIComponent(userId)}/threads_publish`;
  const totalAttempts = Math.max(1, Number(maxPublishAttempts) || 1);

  if (initialPublishDelayMs > 0) {
    await sleepImpl(initialPublishDelayMs);
  }

  let lastPubRes = null;
  let lastPubData = {};
  for (let attempt = 1; attempt <= totalAttempts; attempt += 1) {
    const pubRes = await fetchImpl(publishEndpoint, {
      method: 'POST',
      signal: AbortSignal.timeout(15000),
      body: new URLSearchParams({
        creation_id: creationId,
        access_token: token,
      }),
    });
    const pubData = await pubRes.json().catch(() => ({}));
    if (pubRes.ok && !pubData.error) {
      return { ok: true, id: String(pubData.id || creationId) };
    }
    lastPubRes = pubRes;
    lastPubData = pubData;
    if (attempt < totalAttempts && isThreadsNotReadyError(pubData)) {
      await sleepImpl(retryDelayMs);
      continue;
    }
    break;
  }

  let statusSuffix = '';
  try {
    const statusUrl = `${THREADS_GRAPH_BASE}/${encodeURIComponent(creationId)}?fields=status,error_message&access_token=${encodeURIComponent(token)}`;
    const statusRes = await fetchImpl(statusUrl, { signal: AbortSignal.timeout(10000) });
    const statusData = await statusRes.json().catch(() => ({}));
    if (statusRes.ok && statusData?.status) {
      const errMsg = statusData.error_message ? ` (${statusData.error_message})` : '';
      statusSuffix = ` | container=${statusData.status}${errMsg}`;
    }
  } catch {
    // Keep original publish error if container status probe fails.
  }

  return {
    ok: false,
    error: redact(
      `${formatThreadsApiError('publish', lastPubRes?.status || 0, lastPubData, token)}${statusSuffix}`,
      token
    ),
  };
}

function resolveAutoReplyMode({ channel, config, forceDryRun }) {
  if (forceDryRun) return 'dry_run';
  if (!config.livePublishEnabled) return 'dry_run';
  if (!channel || channel.connection_mode !== 'live' || channel.active === 0) return 'dry_run';
  return 'live';
}

function isSelfAuthoredEvent(event, channel) {
  if (
    event.commenterId &&
    ((event.accountId && event.commenterId === event.accountId) ||
      (channel?.account_external_id && event.commenterId === channel.account_external_id))
  ) {
    return true;
  }
  if (
    event.ownerId &&
    ((event.accountId && event.ownerId === event.accountId) ||
      (channel?.account_external_id && event.ownerId === channel.account_external_id))
  ) {
    return true;
  }
  if (event.platform === 'threads' && event.commenterUsername && channel?.handle) {
    const cleanAuthor = String(event.commenterUsername).replace(/^@+/, '').trim().toLowerCase();
    const cleanHandle = String(channel.handle).replace(/^@+/, '').trim().toLowerCase();
    if (cleanAuthor && cleanHandle && cleanAuthor === cleanHandle) {
      return true;
    }
  }
  return false;
}

async function processCommentEvent({
  db,
  config,
  env = process.env,
  fetchImpl = globalThis.fetch,
  event,
  source = 'webhook',
  forceDryRun = false,
}) {
  ensureAutomationTables(db);
  if (!event || !SUPPORTED_PLATFORMS.includes(event.platform)) {
    return { status: 'ignored', reason: 'Platform tidak didukung.' };
  }

  const channel = resolveChannelForEvent(db, event);
  // Self-loop guard: never reply to our own page/account comment or self-authored Threads post
  if (isSelfAuthoredEvent(event, channel)) {
    return { status: 'ignored', reason: 'Komentar dari akun sendiri diabaikan.' };
  }

  const prefix =
    event.platform === 'instagram' ? 'ig' : event.platform === 'threads' ? 'th' : 'fb';
  const eventKey =
    source === 'simulator'
      ? `sim:${makeId('evt')}`
      : String(event.eventKey || `${prefix}:${event.commentId}`);

  if (source === 'webhook') {
    const exists = db.prepare('SELECT 1 FROM auto_reply_logs WHERE event_key = ?').get(eventKey);
    if (exists) {
      return { status: 'duplicate', reason: 'Event komentar sudah pernah diproses.' };
    }
  }

  const match = findMatchingRule(db, event, channel);
  if (!match) {
    return { status: 'no_match', reason: 'Tidak ada aturan aktif yang cocok dengan komentar ini.' };
  }
  const { rule, keyword } = match;

  if (source === 'webhook' && isOnCooldown(db, rule, event.commenterId)) {
    return { status: 'cooldown', reason: 'User masih dalam masa cooldown untuk aturan ini.', ruleId: rule.id };
  }

  const now = nowUtcIso();
  const mode = resolveAutoReplyMode({ channel, config, forceDryRun });
  const supportsDm = event.platform !== 'threads';
  const rawCommentReply = rule.reply_comment_enabled ? pickVariant(rule.reply_comment_text) : '';
  const renderedCommentReply = rawCommentReply
    ? renderTemplate(rawCommentReply, {
        name: event.commenterName,
        username: event.commenterUsername,
        keyword,
        linkUrl: !supportsDm && /\{link\}/i.test(rawCommentReply) ? rule.dm_link_url : '',
      })
    : '';
  const renderedDm = supportsDm && rule.dm_enabled
    ? renderTemplate(rule.dm_text, {
        name: event.commenterName,
        username: event.commenterUsername,
        keyword,
        linkUrl: rule.dm_link_url,
      })
    : '';

  const logId = makeId('arl');
  // Reserve event_key atomically before outbound calls so concurrent webhook retries cannot double-send.
  const insertRes = db
    .prepare(
      `INSERT OR IGNORE INTO auto_reply_logs (
        id, rule_id, rule_name, channel_id, platform, event_key, comment_id, media_id,
        commenter_id, commenter_name, comment_text, matched_keyword, mode, source,
        comment_reply_status, comment_reply_text, dm_status, dm_text, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'skipped', ?, 'skipped', ?, ?)`
    )
    .run(
      logId,
      rule.id,
      rule.name,
      channel?.id || null,
      event.platform,
      eventKey,
      event.commentId || '',
      event.mediaId || '',
      event.commenterId || '',
      event.commenterName || '',
      String(event.text || '').slice(0, 1000),
      keyword,
      mode,
      source,
      renderedCommentReply,
      renderedDm,
      now
    );

  if (insertRes.changes === 0) {
    return { status: 'duplicate', reason: 'Event komentar sudah pernah diproses.' };
  }

  let commentReplyStatus = 'skipped';
  let commentReplyId = '';
  let commentReplyError = '';
  let dmStatus = 'skipped';
  let dmMessageId = '';
  let dmError = '';

  if (mode === 'dry_run') {
    if (renderedCommentReply) commentReplyStatus = 'simulated';
    if (renderedDm) dmStatus = 'simulated';
  } else {
    let token = '';
    try {
      token = await resolveChannelToken(channel, config, env);
    } catch (err) {
      const msg = redact(err?.message || 'Gagal membaca token Meta.', '');
      if (renderedCommentReply) {
        commentReplyStatus = 'failed';
        commentReplyError = msg;
      }
      if (renderedDm) {
        dmStatus = 'failed';
        dmError = msg;
      }
    }

    if (!token && !commentReplyError && !dmError) {
      const msg = 'Token akses Meta untuk channel ini belum tersedia.';
      if (renderedCommentReply) {
        commentReplyStatus = 'failed';
        commentReplyError = msg;
      }
      if (renderedDm) {
        dmStatus = 'failed';
        dmError = msg;
      }
    }

    if (token) {
      const graphVersion = config.metaGraphVersion || DEFAULT_GRAPH_VERSION;
      const targetAccountId = channel?.account_external_id || event.accountId || '';

      if (renderedCommentReply) {
        try {
          const out =
            event.platform === 'threads'
              ? await sendThreadsReply({
                  accountId: targetAccountId,
                  commentId: event.commentId,
                  message: renderedCommentReply,
                  token,
                  fetchImpl,
                })
              : await sendMetaCommentReply({
                  platform: event.platform,
                  commentId: event.commentId,
                  message: renderedCommentReply,
                  token,
                  graphVersion,
                  fetchImpl,
                });
          if (out.ok) {
            commentReplyStatus = 'sent';
            commentReplyId = out.id;
          } else {
            commentReplyStatus = 'failed';
            commentReplyError = out.error;
          }
        } catch (err) {
          commentReplyStatus = 'failed';
          commentReplyError = redact(err?.message || err, token);
        }
      }

      if (renderedDm) {
        try {
          const out = await sendMetaPrivateReply({
            accountId: targetAccountId,
            commentId: event.commentId,
            message: renderedDm,
            token,
            graphVersion,
            fetchImpl,
          });
          if (out.ok) {
            dmStatus = 'sent';
            dmMessageId = out.id;
          } else {
            dmStatus = 'failed';
            dmError = out.error;
          }
        } catch (err) {
          dmStatus = 'failed';
          dmError = redact(err?.message || err, token);
        }
      }
    }
  }

  db.prepare(
    `UPDATE auto_reply_logs
     SET comment_reply_status = ?, comment_reply_id = ?, comment_reply_error = ?,
         dm_status = ?, dm_message_id = ?, dm_error = ?
     WHERE id = ?`
  ).run(commentReplyStatus, commentReplyId, commentReplyError, dmStatus, dmMessageId, dmError, logId);

  if (source === 'webhook') {
    db.prepare('UPDATE auto_reply_rules SET hit_count = hit_count + 1, updated_at = ? WHERE id = ?').run(now, rule.id);
    if (mode === 'live') {
      const tg = getTelegramConfig(env);
      const notifyText = [
        `<b>[SosmedHub] Auto-Reply ${escapeHtml(event.platform.toUpperCase())}</b>`,
        `Aturan: ${escapeHtml(rule.name)} (keyword: <b>${escapeHtml(keyword)}</b>)`,
        `Dari: ${escapeHtml(event.commenterName || event.commenterId || 'Pengguna')}`,
        `Komentar: ${escapeHtml(String(event.text || '').slice(0, 180))}`,
        `Balas komentar: ${escapeHtml(commentReplyStatus)}${commentReplyError ? ` (${escapeHtml(commentReplyError)})` : ''}`,
        `Kirim DM: ${escapeHtml(dmStatus)}${event.platform === 'threads' && dmStatus === 'skipped' ? ' (tidak didukung di Threads)' : dmError ? ` (${escapeHtml(dmError)})` : ''}`,
      ].join('\n');
      Promise.resolve(notifyTelegram(tg, notifyText, { fetchImpl })).catch(() => {});
    }
  }

  const savedLog = db.prepare('SELECT * FROM auto_reply_logs WHERE id = ?').get(logId);
  return {
    status: 'matched',
    mode,
    rule: formatRule(rule),
    matchedKeyword: keyword,
    log: formatLog(savedLog),
  };
}

function getAutomationStatus({ db, config, env = process.env, meta = null }) {
  ensureAutomationTables(db);
  const rulesTotal = db.prepare('SELECT COUNT(*) AS c FROM auto_reply_rules').get().c;
  const rulesActive = db.prepare('SELECT COUNT(*) AS c FROM auto_reply_rules WHERE enabled = 1').get().c;
  const countsRow = db
    .prepare(
      `SELECT
        SUM(CASE WHEN comment_reply_status IN ('sent', 'simulated') THEN 1 ELSE 0 END) AS comment_replies,
        SUM(CASE WHEN dm_status IN ('sent', 'simulated') THEN 1 ELSE 0 END) AS dm_sent,
        SUM(CASE WHEN comment_reply_status = 'failed' OR dm_status = 'failed' THEN 1 ELSE 0 END) AS failed
       FROM auto_reply_logs`
    )
    .get();
  const liveChannels = db
    .prepare(
      "SELECT COUNT(*) AS c FROM channels WHERE platform IN ('instagram', 'facebook') AND active = 1 AND connection_mode = 'live'"
    )
    .get().c;
  const threadsLiveChannels = db
    .prepare(
      "SELECT COUNT(*) AS c FROM channels WHERE platform = 'threads' AND active = 1 AND connection_mode = 'live'"
    )
    .get().c;

  const base = String(config.publicBaseUrl || env.META_WEBHOOK_BASE_URL || '')
    .trim()
    .replace(/\/+$/, '');
  return {
    livePublishEnabled: Boolean(config.livePublishEnabled),
    verifyTokenConfigured: Boolean(getWebhookVerifyToken(env)),
    appSecretConfigured: Boolean(getWebhookAppSecret(env, meta)),
    webhookUrl: base ? `${base}/api/meta/webhook` : '/api/meta/webhook',
    threadsVerifyTokenConfigured: Boolean(getThreadsWebhookVerifyToken(env)),
    threadsAppSecretConfigured: Boolean(getThreadsWebhookAppSecret(env, meta)),
    threadsWebhookUrl: base ? `${base}/api/threads/webhook` : '/api/threads/webhook',
    metaGraphVersion: config.metaGraphVersion || DEFAULT_GRAPH_VERSION,
    liveChannelsCount: Number(liveChannels || 0),
    threadsLiveChannelsCount: Number(threadsLiveChannels || 0),
    stats: {
      rulesTotal: Number(rulesTotal || 0),
      rulesActive: Number(rulesActive || 0),
      commentReplies: Number(countsRow?.comment_replies || 0),
      dmSent: Number(countsRow?.dm_sent || 0),
      failed: Number(countsRow?.failed || 0),
    },
  };
}

function validateRuleInput(body, existing = null) {
  const name = body.name !== undefined ? String(body.name || '').trim() : existing?.name || '';
  if (!name) return { ok: false, error: 'Nama aturan wajib diisi.' };
  const platform = body.platform !== undefined ? String(body.platform || '').toLowerCase() : existing?.platform || 'all';
  if (!RULE_PLATFORMS.includes(platform)) {
    return { ok: false, error: 'Platform aturan tidak valid (all/ig_fb/instagram/facebook/threads).' };
  }
  const matchMode = body.matchMode !== undefined ? String(body.matchMode || '').toLowerCase() : existing?.match_mode || 'word';
  if (!MATCH_MODES.includes(matchMode)) return { ok: false, error: 'Mode pencocokan tidak valid.' };
  const keywords =
    body.keywords !== undefined
      ? normalizeKeywords(body.keywords)
      : existing
        ? parseKeywordsJson(existing.keywords_json)
        : [];
  if (keywords.length === 0) return { ok: false, error: 'Minimal satu kata kunci/slogan wajib diisi.' };

  const replyCommentEnabled =
    body.replyCommentEnabled !== undefined
      ? Boolean(body.replyCommentEnabled)
      : existing
        ? Boolean(existing.reply_comment_enabled)
        : true;
  const replyCommentText =
    body.replyCommentText !== undefined
      ? String(body.replyCommentText || '').trim().slice(0, 2000)
      : existing?.reply_comment_text || '';
  const dmEnabled =
    body.dmEnabled !== undefined ? Boolean(body.dmEnabled) : existing ? Boolean(existing.dm_enabled) : true;
  const dmText =
    body.dmText !== undefined ? String(body.dmText || '').trim().slice(0, 2000) : existing?.dm_text || '';
  const dmLinkUrl =
    body.dmLinkUrl !== undefined ? String(body.dmLinkUrl || '').trim().slice(0, 500) : existing?.dm_link_url || '';

  if (platform === 'threads') {
    if (dmEnabled) {
      return {
        ok: false,
        error: 'Threads belum mendukung Auto-DM/Private Reply API. Nonaktifkan Kirim DM untuk aturan khusus Threads.',
      };
    }
    if (!replyCommentEnabled) {
      return {
        ok: false,
        error: 'Threads hanya mendukung Balas Komentar publik. Aktifkan Balas Komentar.',
      };
    }
  }

  if (!replyCommentEnabled && !dmEnabled) {
    return { ok: false, error: 'Aktifkan minimal satu aksi: Balas Komentar atau Kirim DM.' };
  }
  if (replyCommentEnabled && !replyCommentText) {
    return { ok: false, error: 'Teks balasan komentar wajib diisi jika fitur Balas Komentar aktif.' };
  }
  if (dmEnabled && !dmText) {
    return { ok: false, error: 'Teks pesan DM wajib diisi jika fitur Kirim DM aktif.' };
  }
  if (dmLinkUrl && !isValidHttpUrl(dmLinkUrl)) {
    return { ok: false, error: 'Link DM wajib diawali http:// atau https://.' };
  }

  const cooldownRaw =
    body.cooldownMinutes !== undefined ? Number(body.cooldownMinutes) : Number(existing?.cooldown_minutes ?? 60);
  const cooldownMinutes = Number.isFinite(cooldownRaw) ? Math.max(0, Math.min(10080, Math.floor(cooldownRaw))) : 60;
  const priorityRaw = body.priority !== undefined ? Number(body.priority) : Number(existing?.priority ?? 0);
  const priority = Number.isFinite(priorityRaw) ? Math.max(-100, Math.min(100, Math.floor(priorityRaw))) : 0;

  return {
    ok: true,
    value: {
      name: name.slice(0, 100),
      platform,
      channelId: body.channelId !== undefined ? String(body.channelId || '').trim().slice(0, 80) : existing?.channel_id || '',
      targetMediaId:
        body.targetMediaId !== undefined ? String(body.targetMediaId || '').trim().slice(0, 120) : existing?.target_media_id || '',
      keywords,
      matchMode,
      topLevelOnly:
        body.topLevelOnly !== undefined ? (body.topLevelOnly ? 1 : 0) : existing ? existing.top_level_only : 1,
      replyCommentEnabled: replyCommentEnabled ? 1 : 0,
      replyCommentText,
      dmEnabled: dmEnabled ? 1 : 0,
      dmText,
      dmLinkUrl,
      cooldownMinutes,
      priority,
      enabled: body.enabled !== undefined ? (body.enabled ? 1 : 0) : existing ? existing.enabled : 1,
    },
  };
}

module.exports = {
  ensureAutomationTables,
  normalizeKeywords,
  matchKeyword,
  renderTemplate,
  pickVariant,
  parseMetaWebhookEvents,
  parseThreadsWebhookEvents,
  verifyWebhookChallenge,
  verifyMetaSignature,
  getWebhookVerifyToken,
  getWebhookAppSecret,
  getThreadsWebhookVerifyToken,
  getThreadsWebhookAppSecret,
  sendThreadsReply,
  processCommentEvent,
  getAutomationStatus,
  validateRuleInput,
  formatRule,
  formatLog,
};
