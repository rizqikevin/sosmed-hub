'use strict';

const fs = require('node:fs');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const { nowUtcIso } = require('./config');

function makeId(prefix = '') {
  const raw = crypto.randomBytes(6).toString('hex');
  return prefix ? `${prefix}_${raw}` : raw;
}

function openDatabase(config) {
  fs.mkdirSync(config.dataDir, { recursive: true });
  fs.mkdirSync(config.mediaDir, { recursive: true });

  const db = new DatabaseSync(config.dbPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');

  migrate(db);
  seedDefaultChannelsIfEmpty(db);
  return db;
}

function migrate(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS channels (
      id TEXT PRIMARY KEY,
      platform TEXT NOT NULL,
      name TEXT NOT NULL,
      handle TEXT NOT NULL DEFAULT '',
      brand_group TEXT NOT NULL DEFAULT 'Utama',
      connection_mode TEXT NOT NULL DEFAULT 'dry_run' CHECK (connection_mode IN ('dry_run', 'live', 'webhook')),
      env_token_key TEXT NOT NULL DEFAULT '',
      account_external_id TEXT NOT NULL DEFAULT '',
      webhook_url TEXT NOT NULL DEFAULT '',
      daily_cap INTEGER NOT NULL DEFAULT 3 CHECK (daily_cap >= 1 AND daily_cap <= 25),
      active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
      sort_order INTEGER NOT NULL DEFAULT 0,
      notes TEXT NOT NULL DEFAULT '',
      default_first_comment TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS slot_rules (
      id TEXT PRIMARY KEY,
      channel_id TEXT NOT NULL,
      day_of_week INTEGER NOT NULL CHECK (day_of_week >= 0 AND day_of_week <= 6),
      time_hhmm TEXT NOT NULL,
      label TEXT NOT NULL DEFAULT '',
      enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
      UNIQUE (channel_id, day_of_week, time_hhmm),
      FOREIGN KEY (channel_id) REFERENCES channels(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS posts (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL DEFAULT '',
      global_caption TEXT NOT NULL DEFAULT '',
      first_comment TEXT NOT NULL DEFAULT '',
      pillar TEXT NOT NULL DEFAULT 'Umum',
      tags_json TEXT NOT NULL DEFAULT '[]',
      is_demo INTEGER NOT NULL DEFAULT 0 CHECK (is_demo IN (0, 1)),
      source_ref TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS post_targets (
      id TEXT PRIMARY KEY,
      post_id TEXT NOT NULL,
      channel_id TEXT NOT NULL,
      caption_override TEXT,
      title_override TEXT,
      first_comment_override TEXT,
      status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'scheduled', 'publishing', 'published', 'failed')),
      scheduled_at TEXT,
      published_at TEXT,
      attempts INTEGER NOT NULL DEFAULT 0,
      last_error TEXT NOT NULL DEFAULT '',
      external_post_id TEXT NOT NULL DEFAULT '',
      idempotency_key TEXT NOT NULL UNIQUE,
      publish_mode TEXT NOT NULL DEFAULT 'dry_run',
      post_format TEXT NOT NULL DEFAULT 'auto' CHECK (post_format IN ('auto', 'feed', 'carousel', 'stories')),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (post_id) REFERENCES posts(id) ON DELETE CASCADE,
      FOREIGN KEY (channel_id) REFERENCES channels(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_targets_status_sched ON post_targets(status, scheduled_at);
    CREATE INDEX IF NOT EXISTS idx_targets_channel_sched ON post_targets(channel_id, scheduled_at);

    CREATE TABLE IF NOT EXISTS media_assets (
      id TEXT PRIMARY KEY,
      original_name TEXT NOT NULL,
      stored_name TEXT NOT NULL UNIQUE,
      mime_type TEXT NOT NULL,
      media_kind TEXT NOT NULL CHECK (media_kind IN ('image', 'video')),
      size_bytes INTEGER NOT NULL,
      sha256 TEXT NOT NULL,
      width INTEGER,
      height INTEGER,
      duration_sec REAL,
      alt_text TEXT NOT NULL DEFAULT '',
      tags_json TEXT NOT NULL DEFAULT '[]',
      thumbnail_name TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS post_media (
      post_id TEXT NOT NULL,
      media_id TEXT NOT NULL,
      position INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (post_id, media_id),
      FOREIGN KEY (post_id) REFERENCES posts(id) ON DELETE CASCADE,
      FOREIGN KEY (media_id) REFERENCES media_assets(id) ON DELETE RESTRICT
    );

    CREATE TABLE IF NOT EXISTS publish_logs (
      id TEXT PRIMARY KEY,
      target_id TEXT,
      post_id TEXT,
      channel_id TEXT,
      platform TEXT NOT NULL DEFAULT '',
      mode TEXT NOT NULL,
      status TEXT NOT NULL,
      payload_hash TEXT NOT NULL DEFAULT '',
      message TEXT NOT NULL DEFAULT '',
      response_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_logs_created ON publish_logs(created_at DESC);

    CREATE TABLE IF NOT EXISTS post_metrics (
      target_id TEXT PRIMARY KEY,
      views INTEGER NOT NULL DEFAULT 0 CHECK (views >= 0),
      likes INTEGER NOT NULL DEFAULT 0 CHECK (likes >= 0),
      comments INTEGER NOT NULL DEFAULT 0 CHECK (comments >= 0),
      saves INTEGER NOT NULL DEFAULT 0 CHECK (saves >= 0),
      shares INTEGER NOT NULL DEFAULT 0 CHECK (shares >= 0),
      notes TEXT NOT NULL DEFAULT '',
      recorded_at TEXT NOT NULL,
      FOREIGN KEY (target_id) REFERENCES post_targets(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS app_meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS content_templates (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL DEFAULT 'caption' CHECK (kind IN ('caption', 'hook', 'cta', 'hashtags', 'first_comment')),
      name TEXT NOT NULL,
      niche TEXT NOT NULL DEFAULT 'Umum',
      platform TEXT NOT NULL DEFAULT 'all',
      content TEXT NOT NULL,
      tags_json TEXT NOT NULL DEFAULT '[]',
      usage_count INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_templates_kind_niche ON content_templates(kind, niche);

    CREATE TABLE IF NOT EXISTS short_links (
      id TEXT PRIMARY KEY,
      slug TEXT NOT NULL UNIQUE,
      label TEXT NOT NULL,
      niche TEXT NOT NULL DEFAULT 'Umum',
      target_url TEXT NOT NULL,
      utm_source TEXT NOT NULL DEFAULT '',
      utm_medium TEXT NOT NULL DEFAULT '',
      utm_campaign TEXT NOT NULL DEFAULT '',
      utm_content TEXT NOT NULL DEFAULT '',
      final_url TEXT NOT NULL,
      click_count INTEGER NOT NULL DEFAULT 0,
      last_clicked_at TEXT,
      active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_short_links_slug ON short_links(slug);
  `);

  const channelCols = new Set(db.prepare('PRAGMA table_info(channels)').all().map((c) => c.name));
  if (!channelCols.has('default_first_comment')) {
    db.exec("ALTER TABLE channels ADD COLUMN default_first_comment TEXT NOT NULL DEFAULT '';");
  }
  const targetCols = new Set(db.prepare('PRAGMA table_info(post_targets)').all().map((c) => c.name));
  if (!targetCols.has('post_format')) {
    db.exec("ALTER TABLE post_targets ADD COLUMN post_format TEXT NOT NULL DEFAULT 'auto' CHECK (post_format IN ('auto', 'feed', 'carousel', 'stories'));");
  }
  const mediaCols = new Set(db.prepare('PRAGMA table_info(media_assets)').all().map((c) => c.name));
  if (!mediaCols.has('thumbnail_name')) {
    db.exec("ALTER TABLE media_assets ADD COLUMN thumbnail_name TEXT NOT NULL DEFAULT '';");
  }
}

function seedDefaultChannelsIfEmpty(db) {
  const count = db.prepare('SELECT COUNT(*) AS c FROM channels').get().c;
  const seeded = db.prepare("SELECT value FROM app_meta WHERE key = 'initial_channels_seeded'").get();
  if (count > 0 || seeded) return;

  const now = nowUtcIso();
  const defaults = [
    {
      id: 'ch_ig_edutech',
      platform: 'instagram',
      name: 'Instagram Reels',
      handle: '@akun_instagram',
      brand_group: 'Konten Kreator',
      env_token_key: 'IG_ACCESS_TOKEN',
      notes: 'Ubah handle di tab Akun & Integrasi. Default mode simulasi aman.',
      slots: [[1, '19:00', 'Slot Senin'], [3, '19:00', 'Slot Rabu'], [5, '19:00', 'Slot Jumat']],
    },
    {
      id: 'ch_fb_pro',
      platform: 'facebook',
      name: 'Facebook Pro',
      handle: 'Halaman / Profil FB Pro',
      brand_group: 'Konten Kreator',
      env_token_key: 'FB_PAGE_ACCESS_TOKEN',
      notes: 'Cocok untuk cross-post Reels dan edukasi praktis.',
      slots: [[2, '12:00', 'Slot Selasa Siang'], [4, '19:30', 'Slot Kamis Malam'], [6, '10:00', 'Slot Sabtu']],
    },
    {
      id: 'ch_tiktok',
      platform: 'tiktok',
      name: 'TikTok',
      handle: '@akun_tiktok',
      brand_group: 'Konten Kreator',
      env_token_key: '',
      notes: 'Kirim lewat Webhook (n8n/Make) atau ekspor manual Siap Upload.',
      slots: [[1, '20:00', 'Prime Time'], [3, '20:00', 'Prime Time'], [5, '20:00', 'Prime Time']],
    },
    {
      id: 'ch_threads',
      platform: 'threads',
      name: 'Threads',
      handle: '@akun_threads',
      brand_group: 'Bisnis & Edu',
      env_token_key: 'THREADS_ACCESS_TOKEN',
      notes: 'Ringkas maksimal 500 karakter per post.',
      slots: [[1, '08:30', 'Pagi'], [4, '08:30', 'Pagi']],
    },
    {
      id: 'ch_yt_shorts',
      platform: 'youtube',
      name: 'YouTube Shorts',
      handle: 'Channel YouTube',
      brand_group: 'Konten Kreator',
      env_token_key: '',
      notes: 'Wajib judul <= 100 karakter dan media vertikal 9:16.',
      slots: [[2, '18:30', 'Sore'], [6, '19:00', 'Malam']],
    },
  ];

  const insCh = db.prepare(`
    INSERT INTO channels (id, platform, name, handle, brand_group, connection_mode, env_token_key, account_external_id, webhook_url, daily_cap, active, sort_order, notes, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, 'dry_run', ?, '', '', 3, 1, ?, ?, ?, ?)
  `);
  const insSlot = db.prepare(`
    INSERT INTO slot_rules (id, channel_id, day_of_week, time_hhmm, label, enabled)
    VALUES (?, ?, ?, ?, ?, 1)
  `);

  db.exec('BEGIN');
  try {
    defaults.forEach((ch, idx) => {
      insCh.run(ch.id, ch.platform, ch.name, ch.handle, ch.brand_group, ch.env_token_key, idx, ch.notes, now, now);
      for (const [dow, hhmm, label] of ch.slots) {
        insSlot.run(makeId('sl'), ch.id, dow, hhmm, label);
      }
    });
    db.prepare("INSERT INTO app_meta (key, value) VALUES ('initial_channels_seeded', ?)").run(now);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

module.exports = {
  makeId,
  openDatabase,
};
