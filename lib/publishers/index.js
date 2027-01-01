'use strict';

const crypto = require('node:crypto');
const { publishMeta } = require('./meta');
const { publishWebhook } = require('./webhook');
const { buildMediaUrlsForDispatch } = require('../media');

function hashPayload(payload) {
  return crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex').slice(0, 16);
}

/**
 * Determine effective publish mode strictly enforcing INV-03:
 * Default is ALWAYS 'dry_run' unless LIVE_PUBLISH_ENABLED=true AND credentials are configured.
 */
function resolveEffectiveMode(channel, config, env = process.env) {
  const mode = channel.connection_mode || 'dry_run';
  if (!config.livePublishEnabled) {
    return { mode: 'dry_run', reason: 'LIVE_PUBLISH_ENABLED=false (mode aman aktif)' };
  }
  if (mode === 'webhook') {
    if (!channel.webhook_url) {
      return { mode: 'dry_run', reason: 'Webhook URL belum dikonfigurasi' };
    }
    return { mode: 'webhook', reason: 'Webhook siap' };
  }
  if (mode === 'live') {
    if (channel.env_token_key === 'META_OAUTH') {
      const rec = config.meta?.account(channel);
      if (!channel.active || !rec || rec.expiry <= Date.now()) return {mode:'blocked',reason:'Hubungkan ulang akun Meta.'};
      return {mode:'live',reason:'Terhubung melalui OAuth'+(rec.expiry?' · berlaku hingga '+new Date(rec.expiry).toLocaleDateString('id-ID'):'')};
    }
    const tokenKey = channel.env_token_key;
    const token = tokenKey && /^[A-Z0-9_]+$/i.test(tokenKey) ? env[tokenKey] : '';
    if (!token) {
      return { mode: 'dry_run', reason: `Env var ${tokenKey || '(kosong)'} belum diatur` };
    }
    if (!channel.account_external_id) {
      return { mode: 'dry_run', reason: 'Account/Page ID belum diatur' };
    }
    return { mode: 'live', reason: 'Live API siap', token };
  }
  return { mode: 'dry_run', reason: 'Channel disetel ke simulasi lokal' };
}

async function dispatchTarget({
  target,
  post,
  channel,
  media = [],
  config,
  env = process.env,
  fetchImpl,
  metaOptions = {},
}) {
  const effectiveCaption = target.caption_override ?? post.global_caption ?? '';
  const effectiveTitle = target.title_override ?? post.title ?? '';
  const effectiveFirstComment = target.first_comment_override ?? (post.first_comment || channel.default_first_comment || '');

  const mediaBundle = buildMediaUrlsForDispatch({ mediaList: media, config, env });

  const payload = {
    idempotencyKey: target.idempotency_key,
    targetId: target.id,
    postId: post.id,
    channelId: channel.id,
    platform: channel.platform,
    handle: channel.handle,
    accountExternalId: channel.account_external_id || '',
    title: effectiveTitle,
    caption: effectiveCaption,
    firstComment: effectiveFirstComment,
    media: mediaBundle.items,
    mediaUrls: mediaBundle.publicMediaUrls,
    localMediaUrls: mediaBundle.localMediaUrls,
    scheduledAt: target.scheduled_at,
  };
  const payloadHash = hashPayload(payload);

  const resolved = resolveEffectiveMode(channel, config, env);

  if (post.is_demo && resolved.mode !== 'dry_run') throw Error('Konten contoh hanya boleh disimulasikan.');
  if (channel.active === 0) throw Error('Channel tidak aktif.');
  if (resolved.mode === 'blocked' || (resolved.mode === 'dry_run' && config.livePublishEnabled && channel.connection_mode === 'live')) {
    throw Error(resolved.reason);
  }
  if (resolved.mode === 'dry_run') {
    return {
      ok: true,
      mode: 'dry_run',
      payloadHash,
      externalId: `dry_${target.id}`,
      message: `Simulasi berhasil (${resolved.reason}). Tidak ada postingan keluar.`,
      response: {
        simulated: true,
        reason: resolved.reason,
        charCount: [...effectiveCaption].length,
        mediaCount: media.length,
        mediaUrlsCount: mediaBundle.publicMediaUrls.length,
        publicMediaSigned: mediaBundle.signed,
        warnings: mediaBundle.warnings,
      },
    };
  }

  if (resolved.mode === 'webhook') {
    const out = await publishWebhook({
      webhookUrl: channel.webhook_url,
      secret: env.WEBHOOK_SECRET || '',
      allowLocal: Boolean(config.allowLocalWebhooks),
      payload,
      fetchImpl,
    });
    return {
      ok: true,
      mode: 'webhook',
      payloadHash,
      externalId: out.externalId,
      message: 'Payload terkirim ke webhook.',
      response: {
        ...out.response,
        mediaUrlsCount: mediaBundle.publicMediaUrls.length,
        localMediaUrlsCount: mediaBundle.localMediaUrls.length,
      },
    };
  }

  // Live Meta Graph API adapter
  if (['instagram', 'facebook', 'threads'].includes(channel.platform)) {
    if (media.length > 0 && mediaBundle.publicMediaUrls.length === 0) {
      const hint = mediaBundle.warnings[0] || 'PUBLIC_BASE_URL (HTTPS) belum diisi di .env.';
      throw new Error(`Media lokal belum memiliki URL publik HTTPS untuk Meta Graph API: ${hint}`);
    }
    if (mediaBundle.publicMediaItems.some(m=>!m.signed)) throw Error('Siapkan PUBLIC_MEDIA_SECRET untuk tautan media.');
    if (media.length>1 && !(channel.platform==='instagram' && media.length===2 && media.some(m=>m.media_kind==='video') && media.some(m=>m.media_kind==='image'))) {
      throw Error('Gunakan satu media per posting Meta, atau satu video dan satu sampul Instagram.');
    }
    const out = await publishMeta({
      platform: channel.platform,
      token: resolved.token || await config.meta.token(channel),
      accountId: channel.account_external_id,
      title: effectiveTitle,
      caption: effectiveCaption,
      firstComment: effectiveFirstComment,
      mediaUrls: mediaBundle.publicMediaUrls,
      mediaItems: mediaBundle.publicMediaItems,
      graphVersion: config.metaGraphVersion || 'v27.0',
      fetchImpl,
      ...metaOptions,
    });
    if (!out.externalId) throw Error('Meta belum mengembalikan ID. Periksa akun sebelum mencoba ulang.');
    return {
      ok: true,
      mode: 'live',
      payloadHash,
      externalId: out.externalId,
      message: `Berhasil terbit ke ${channel.platform}.`,
      response: out.response,
    };
  }

  throw new Error(`Adapter live belum tersedia untuk ${channel.platform}. Gunakan mode Webhook atau Dry-Run.`);
}

module.exports = {
  hashPayload,
  resolveEffectiveMode,
  dispatchTarget,
};
