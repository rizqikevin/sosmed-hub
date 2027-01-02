'use strict';

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const ROOT_DIR = path.resolve(__dirname, '..');

function loadDotEnv(filePath = path.join(ROOT_DIR, '.env')) {
  if (!fs.existsSync(filePath)) return;
  const content = fs.readFileSync(filePath, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIdx = line.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = line.slice(0, eqIdx).trim();
    if (!/^[A-Z0-9_]+$/i.test(key)) continue;
    let val = line.slice(eqIdx + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (process.env[key] === undefined) {
      process.env[key] = val;
    }
  }
}

loadDotEnv();

function getBool(val, fallback = false) {
  if (val === undefined || val === null || val === '') return fallback;
  return String(val).toLowerCase() === 'true';
}

function getConfig(overrides = {}) {
  const env = overrides.env || process.env;
  const dataDir = path.resolve(overrides.dataDir || env.DATA_DIR || path.join(ROOT_DIR, 'data'));
  const mediaDir = path.resolve(overrides.mediaDir || path.join(dataDir, 'media'));
  const dbPath = path.resolve(overrides.dbPath || path.join(dataDir, 'sosmed-hub.db'));
  const tzOffsetMinutes = Number(overrides.tzOffsetMinutes ?? env.TZ_OFFSET_MINUTES ?? 420); // +07:00 WIB
  const importBaseDir = path.resolve(
    overrides.importBaseDir || env.IMPORT_BASE_DIR || path.join(os.homedir(), 'Desktop', 'Instagram')
  );
  const publicMediaTtlRaw = Number(overrides.publicMediaTtlSec ?? env.PUBLIC_MEDIA_TTL_SEC ?? 3600);
  const publicMediaTtlSec = Number.isFinite(publicMediaTtlRaw)
    ? Math.max(60, Math.min(86400, Math.floor(publicMediaTtlRaw)))
    : 3600;
  const rawGraphVersion = String(overrides.metaGraphVersion ?? env.META_GRAPH_VERSION ?? 'v27.0').trim();
  const metaGraphVersion = /^v\d+\.\d+$/.test(rawGraphVersion) ? rawGraphVersion : 'v27.0';

  return {
    rootDir: ROOT_DIR,
    publicDir: path.join(ROOT_DIR, 'public'),
    dataDir,
    mediaDir,
    dbPath,
    port: Number(overrides.port ?? env.PORT ?? 4310),
    host: overrides.host || env.HOST || '127.0.0.1',
    tzOffsetMinutes: Number.isFinite(tzOffsetMinutes) ? tzOffsetMinutes : 420,
    tzLabel: tzOffsetMinutes === 420 ? 'WIB' : `UTC${tzOffsetMinutes >= 0 ? '+' : ''}${tzOffsetMinutes / 60}`,
    livePublishEnabled: getBool(overrides.livePublishEnabled ?? env.LIVE_PUBLISH_ENABLED, false),
    allowLocalWebhooks: getBool(overrides.allowLocalWebhooks ?? env.ALLOW_LOCAL_WEBHOOKS, false),
    publicBaseUrl: String(overrides.publicBaseUrl ?? env.PUBLIC_BASE_URL ?? '').trim().replace(/\/+$/, ''),
    publicMediaTtlSec,
    webhookLocalMediaBase: String(overrides.webhookLocalMediaBase ?? env.WEBHOOK_LOCAL_MEDIA_BASE ?? '').trim().replace(/\/+$/, ''),
    metaGraphVersion,
    maxUploadBytes: Number(overrides.maxUploadBytes ?? 50 * 1024 * 1024), // 50 MB
    importBaseDir,
    schedulerIntervalMs: Number(overrides.schedulerIntervalMs ?? 15000),
    imageAi: {
      baseUrl: String(env.IMAGE_AI_BASE_URL ?? 'https://api.openai.com/v1').trim(),
      apiKey: String(env.IMAGE_AI_API_KEY ?? '').trim(),
      model: String(env.IMAGE_AI_MODEL ?? 'gpt-image-1').trim(),
      edits: getBool(env.IMAGE_AI_EDITS, false),
      timeoutMs: Number(env.IMAGE_AI_TIMEOUT_MS ?? 120000),
    },
    ai: {
      baseUrl: String(overrides.aiBaseUrl ?? env.AI_BASE_URL ?? 'https://api.openai.com/v1').trim(),
      apiKey: String(overrides.aiApiKey ?? env.AI_API_KEY ?? env.OPENAI_API_KEY ?? '').trim(),
      model: String(overrides.aiModel ?? env.AI_MODEL ?? 'gpt-4o-mini').trim(),
      timeoutMs: Number(overrides.aiTimeoutMs ?? env.AI_TIMEOUT_MS ?? 45000),
    },
  };
}

/**
 * Convert a UTC ISO timestamp (or Date) to local WIB parts cleanly without relying on host TZ.
 */
function utcToLocalParts(isoOrDate, tzOffsetMinutes = 420) {
  const d = isoOrDate instanceof Date ? isoOrDate : new Date(isoOrDate);
  if (Number.isNaN(d.getTime())) return null;
  const shifted = new Date(d.getTime() + tzOffsetMinutes * 60_000);
  const year = shifted.getUTCFullYear();
  const month = shifted.getUTCMonth() + 1;
  const day = shifted.getUTCDate();
  const hour = shifted.getUTCHours();
  const minute = shifted.getUTCMinutes();
  const dow = shifted.getUTCDay(); // 0=Sun..6=Sat
  const pad = (n) => String(n).padStart(2, '0');
  return {
    year,
    month,
    day,
    hour,
    minute,
    dow,
    dateKey: `${year}-${pad(month)}-${pad(day)}`,
    timeKey: `${pad(hour)}:${pad(minute)}`,
    minuteBucket: `${year}-${pad(month)}-${pad(day)}T${pad(hour)}:${pad(minute)}`,
    isoLocal: `${year}-${pad(month)}-${pad(day)}T${pad(hour)}:${pad(minute)}`,
  };
}

/**
 * Parse a local datetime string ("YYYY-MM-DDTHH:mm" or with seconds) or ISO string with offset/Z
 * and return canonical UTC ISO-8601 string ("...Z").
 */
function parseToUtcIso(input, tzOffsetMinutes = 420) {
  if (!input || typeof input !== 'string') return null;
  const trimmed = input.trim();
  if (!trimmed) return null;

  // Explicit Z or numeric offset
  if (/(?:Z|[+-]\d{2}:\d{2})$/i.test(trimmed)) {
    const d = new Date(trimmed);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }

  // Naive local datetime: YYYY-MM-DDTHH:mm(:ss)? or YYYY-MM-DD HH:mm(:ss)?
  const m = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})[T\s](\d{2}):(\d{2})(?::(\d{2}))?$/);
  if (!m) return null;
  const [, y, mo, da, h, mi, s = '00'] = m;
  const yi = Number(y), moi = Number(mo), dai = Number(da), hi = Number(h), mii = Number(mi), si = Number(s);
  if (moi < 1 || moi > 12 || dai < 1 || dai > 31 || hi > 23 || mii > 59 || si > 59) return null;
  const utcMs = Date.UTC(yi, moi - 1, dai, hi, mii, si) - tzOffsetMinutes * 60_000;
  const d = new Date(utcMs);
  // Reject calendar rollovers like 2026-02-31
  const check = utcToLocalParts(d, tzOffsetMinutes);
  if (!check || check.year !== yi || check.month !== moi || check.day !== dai) return null;
  return d.toISOString();
}

/**
 * Build a UTC Date from local YYYY-MM-DD and HH:mm in tzOffsetMinutes.
 */
function localToUtcDate(year, month, day, hour, minute, tzOffsetMinutes = 420) {
  return new Date(Date.UTC(year, month - 1, day, hour, minute, 0, 0) - tzOffsetMinutes * 60_000);
}

function nowUtcIso() {
  return new Date().toISOString();
}

module.exports = {
  ROOT_DIR,
  loadDotEnv,
  getConfig,
  utcToLocalParts,
  parseToUtcIso,
  localToUtcDate,
  nowUtcIso,
};
