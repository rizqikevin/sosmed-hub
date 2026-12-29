'use strict';

const DEFAULT_GRAPH_VERSION = 'v27.0';

function redact(text, secret) {
  let out = String(text || '');
  if (secret && secret.length > 4) {
    out = out.split(secret).join('[REDACTED]');
  }
  return out.slice(0, 500);
}

function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function inferMediaKindFromUrl(url, mimeType = '') {
  const mime = String(mimeType || '').toLowerCase();
  if (mime.startsWith('video/')) return 'video';
  if (mime.startsWith('image/')) return 'image';
  const clean = String(url || '').split('?')[0].toLowerCase();
  if (clean.endsWith('.mp4') || clean.endsWith('.mov') || clean.endsWith('.m4v') || clean.endsWith('.webm')) {
    return 'video';
  }
  return 'image';
}

function normalizeMediaItems({ mediaItems = [], mediaUrls = [] }) {
  const raw =
    Array.isArray(mediaItems) && mediaItems.length > 0
      ? mediaItems
      : (Array.isArray(mediaUrls) ? mediaUrls : []).map((url) => ({ url, kind: inferMediaKindFromUrl(url) }));

  return raw
    .filter((item) => item && typeof item.url === 'string' && item.url.trim())
    .map((item) => ({
      url: item.url.trim(),
      kind: item.kind === 'video' || item.kind === 'image' ? item.kind : inferMediaKindFromUrl(item.url, item.mimeType),
      mimeType: item.mimeType || '',
    }));
}

function assertHttpsMediaUrl(url, label) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`${label}: URL media tidak valid.`);
  }
  if (parsed.protocol !== 'https:') {
    throw new Error(`${label}: Meta Graph API wajib URL media publik HTTPS.`);
  }
}

async function pollContainerStatus({
  statusUrl,
  statusField = 'status_code',
  token,
  fetchImpl,
  pollIntervalMs = 5000,
  maxPollAttempts = 24,
  sleepImpl = defaultSleep,
  platformLabel = 'Meta',
}) {
  let lastStatus = 'UNKNOWN';
  for (let attempt = 0; attempt < maxPollAttempts; attempt++) {
    const res = await fetchImpl(statusUrl, { method: 'GET' });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.error) {
      throw new Error(`${platformLabel} status error (${res.status}): ${redact(data?.error?.message || res.statusText, token)}`);
    }
    const status = String(data[statusField] || data.status || '').toUpperCase();
    lastStatus = status || 'UNKNOWN';
    if (status === 'FINISHED' || status === 'PUBLISHED') {
      return { status, raw: data };
    }
    if (status === 'ERROR' || status === 'EXPIRED') {
      const detail = data.error_message || data.status || status;
      throw new Error(`${platformLabel} pemrosesan video gagal (${status}): ${redact(detail, token)}`);
    }
    if (attempt < maxPollAttempts - 1 && pollIntervalMs > 0) {
      await sleepImpl(pollIntervalMs);
    }
  }
  throw new Error(`${platformLabel} timeout menunggu pemrosesan video (status terakhir: ${lastStatus}).`);
}

async function postFirstComment({ endpoint, token, message, fetchImpl }) {
  const clean = String(message || '').trim();
  if (!clean) return { posted: false };
  try {
    const body = new URLSearchParams({ message: clean, access_token: token });
    const res = await fetchImpl(endpoint, { method: 'POST', body });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.error) {
      return { posted: false, error: redact(data?.error?.message || `HTTP ${res.status}`, token) };
    }
    return { posted: true, id: data.id ? String(data.id) : null };
  } catch (err) {
    return { posted: false, error: redact(err?.message || err, token) };
  }
}

async function publishMeta({
  platform,
  token,
  accountId,
  title = '',
  caption = '',
  firstComment = '',
  mediaUrls = [],
  mediaItems = [],
  graphVersion = DEFAULT_GRAPH_VERSION,
  fetchImpl = globalThis.fetch,
  pollIntervalMs = 5000,
  maxPollAttempts = 24,
  sleepImpl = defaultSleep,
}) {
  if (!token) throw new Error('Token Meta Graph API belum tersedia di environment.');
  if (!accountId) throw new Error('Account / Page ID belum diisi pada pengaturan channel.');
  if (typeof fetchImpl !== 'function') throw new Error('fetch tidak tersedia di runtime Node.');

  const ver = /^v\d+\.\d+$/.test(String(graphVersion || '')) ? graphVersion : DEFAULT_GRAPH_VERSION;
  const items = normalizeMediaItems({ mediaItems, mediaUrls });
  const videoItem = items.find((i) => i.kind === 'video') || null;
  const imageItem = items.find((i) => i.kind === 'image') || null;

  if (platform === 'facebook') {
    let endpoint;
    let bodyParams;
    let kind = 'feed';

    if (videoItem) {
      assertHttpsMediaUrl(videoItem.url, 'Facebook Page Video');
      endpoint = `https://graph.facebook.com/${ver}/${encodeURIComponent(accountId)}/videos`;
      bodyParams = { file_url: videoItem.url, description: caption, access_token: token };
      if (String(title || '').trim()) bodyParams.title = String(title).trim().slice(0, 200);
      kind = 'video';
    } else if (imageItem) {
      assertHttpsMediaUrl(imageItem.url, 'Facebook Page Photo');
      endpoint = `https://graph.facebook.com/${ver}/${encodeURIComponent(accountId)}/photos`;
      bodyParams = { url: imageItem.url, caption, access_token: token };
      kind = 'photo';
    } else {
      endpoint = `https://graph.facebook.com/${ver}/${encodeURIComponent(accountId)}/feed`;
      bodyParams = { message: caption, access_token: token };
      kind = 'feed';
    }

    const res = await fetchImpl(endpoint, { method: 'POST', body: new URLSearchParams(bodyParams) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.error) {
      throw new Error(`Meta FB error (${res.status}): ${redact(data?.error?.message || res.statusText, token)}`);
    }
    const publishedId = String(data.post_id || data.id || '');
    const commentRes = publishedId
      ? await postFirstComment({
          endpoint: `https://graph.facebook.com/${ver}/${encodeURIComponent(publishedId)}/comments`,
          token,
          message: firstComment,
          fetchImpl,
        })
      : { posted: false };

    return {
      externalId: publishedId,
      response: {
        id: data.id,
        postId: data.post_id || null,
        platform: 'facebook',
        mediaKind: kind,
        endpoint: kind === 'video' ? 'videos' : kind === 'photo' ? 'photos' : 'feed',
        firstComment: commentRes,
      },
    };
  }

  if (platform === 'instagram') {
    const primary = videoItem || imageItem;
    if (!primary) {
      throw new Error(
        'Instagram Graph API membutuhkan URL media publik HTTPS (isi PUBLIC_BASE_URL di .env atau gunakan mode Webhook n8n).'
      );
    }
    assertHttpsMediaUrl(primary.url, 'Instagram');

    const createUrl = `https://graph.facebook.com/${ver}/${encodeURIComponent(accountId)}/media`;
    const isReel = primary.kind === 'video';
    const createParams = { caption, access_token: token };

    if (isReel) {
      createParams.media_type = 'REELS';
      createParams.video_url = primary.url;
      createParams.share_to_feed = 'true';
      if (imageItem) {
        assertHttpsMediaUrl(imageItem.url, 'Instagram Reels Cover');
        createParams.cover_url = imageItem.url;
      }
    } else {
      createParams.image_url = primary.url;
    }

    const cRes = await fetchImpl(createUrl, { method: 'POST', body: new URLSearchParams(createParams) });
    const cData = await cRes.json().catch(() => ({}));
    if (!cRes.ok || cData.error || !cData.id) {
      throw new Error(`Meta IG container error (${cRes.status}): ${redact(cData?.error?.message || cRes.statusText, token)}`);
    }

    let containerStatus = 'SKIPPED';
    if (isReel) {
      const statusUrl = `https://graph.facebook.com/${ver}/${encodeURIComponent(cData.id)}?fields=status_code,status&access_token=${encodeURIComponent(token)}`;
      const polled = await pollContainerStatus({
        statusUrl,
        statusField: 'status_code',
        token,
        fetchImpl,
        pollIntervalMs,
        maxPollAttempts,
        sleepImpl,
        platformLabel: 'Meta IG Reels',
      });
      containerStatus = polled.status;
    }

    const pubUrl = `https://graph.facebook.com/${ver}/${encodeURIComponent(accountId)}/media_publish`;
    const pubBody = new URLSearchParams({ creation_id: cData.id, access_token: token });
    const pRes = await fetchImpl(pubUrl, { method: 'POST', body: pubBody });
    const pData = await pRes.json().catch(() => ({}));
    if (!pRes.ok || pData.error) {
      throw new Error(`Meta IG publish error (${pRes.status}): ${redact(pData?.error?.message || pRes.statusText, token)}`);
    }

    const publishedId = String(pData.id || '');
    const commentRes = publishedId
      ? await postFirstComment({
          endpoint: `https://graph.facebook.com/${ver}/${encodeURIComponent(publishedId)}/comments`,
          token,
          message: firstComment,
          fetchImpl,
        })
      : { posted: false };

    return {
      externalId: publishedId,
      response: {
        id: pData.id,
        containerId: cData.id,
        containerStatus,
        platform: 'instagram',
        mediaKind: isReel ? 'reels' : 'image',
        usedCoverUrl: Boolean(isReel && imageItem),
        firstComment: commentRes,
      },
    };
  }

  if (platform === 'threads') {
    const createUrl = `https://graph.threads.net/v1.0/${encodeURIComponent(accountId)}/threads`;
    const primary = videoItem || imageItem;
    const createParams = { text: caption, access_token: token };

    if (videoItem) {
      assertHttpsMediaUrl(videoItem.url, 'Threads Video');
      createParams.media_type = 'VIDEO';
      createParams.video_url = videoItem.url;
    } else if (imageItem) {
      assertHttpsMediaUrl(imageItem.url, 'Threads Image');
      createParams.media_type = 'IMAGE';
      createParams.image_url = imageItem.url;
    } else {
      createParams.media_type = 'TEXT';
    }

    const cRes = await fetchImpl(createUrl, { method: 'POST', body: new URLSearchParams(createParams) });
    const cData = await cRes.json().catch(() => ({}));
    if (!cRes.ok || cData.error || !cData.id) {
      throw new Error(`Threads container error (${cRes.status}): ${redact(cData?.error?.message || cRes.statusText, token)}`);
    }

    if (videoItem) {
      const statusUrl = `https://graph.threads.net/v1.0/${encodeURIComponent(cData.id)}?fields=status,error_message&access_token=${encodeURIComponent(token)}`;
      await pollContainerStatus({
        statusUrl,
        statusField: 'status',
        token,
        fetchImpl,
        pollIntervalMs,
        maxPollAttempts,
        sleepImpl,
        platformLabel: 'Threads Video',
      });
    }

    const pubUrl = `https://graph.threads.net/v1.0/${encodeURIComponent(accountId)}/threads_publish`;
    const pubBody = new URLSearchParams({ creation_id: cData.id, access_token: token });
    const pRes = await fetchImpl(pubUrl, { method: 'POST', body: pubBody });
    const pData = await pRes.json().catch(() => ({}));
    if (!pRes.ok || pData.error) {
      throw new Error(`Threads publish error (${pRes.status}): ${redact(pData?.error?.message || pRes.statusText, token)}`);
    }
    return {
      externalId: String(pData.id || ''),
      response: {
        id: pData.id,
        containerId: cData.id,
        platform: 'threads',
        mediaKind: primary ? primary.kind : 'text',
      },
    };
  }

  throw new Error(`Platform Meta tidak didukung: ${platform}`);
}

module.exports = { publishMeta, inferMediaKindFromUrl, normalizeMediaItems };
