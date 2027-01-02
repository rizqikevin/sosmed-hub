'use strict';

const DEFAULT_GRAPH_VERSION = 'v27.0';

function redact(text, secret) {
  let out = String(text || '');
  if (secret && secret.length > 4) {
    out = out.split(secret).join('[REDACTED]');
  }
  return out.slice(0, 500);
}

const META_RATE_LIMIT_CODES = new Set([4, 17, 32, 613]);
const PRE_CONNECT_NET_CODES = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN']);
const TRANSIENT_NET_CODES = new Set([
  'ETIMEDOUT',
  'ECONNRESET',
  'ECONNREFUSED',
  'EAI_AGAIN',
  'ENOTFOUND',
  'EPIPE',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
  'UND_ERR_SOCKET',
]);
const AMBIGUOUS_PUBLISH_HINT = ' (status publish ambigu — periksa akun sebelum mencoba ulang agar tidak duplikat).';

function isPermanentMetaCode(code) {
  return (
    code === 190 ||
    code === 10 ||
    code === 100 ||
    code === 803 ||
    (Number.isInteger(code) && code >= 200 && code <= 299)
  );
}

function createMetaPublishError(
  message,
  {
    httpStatus = null,
    metaCode = null,
    metaSubcode = null,
    code = null,
    isTimeout = false,
    retryable = undefined,
    publishStage = null,
    remoteCommitAmbiguous = false,
    containerId = null,
  } = {}
) {
  const err = new Error(message);
  if (Number.isInteger(httpStatus)) err.httpStatus = httpStatus;
  if (Number.isInteger(metaCode)) err.metaCode = metaCode;
  if (Number.isInteger(metaSubcode)) err.metaSubcode = metaSubcode;
  if (code) err.code = code;
  if (isTimeout) err.isTimeout = true;
  if (typeof retryable === 'boolean') err.retryable = retryable;
  if (publishStage) err.publishStage = publishStage;
  if (remoteCommitAmbiguous) err.remoteCommitAmbiguous = true;
  if (containerId) err.containerId = String(containerId);
  return err;
}

async function parseJsonSafe(res) {
  try {
    const data = await res.json();
    if (!data || typeof data !== 'object') {
      return { data: {}, valid: false };
    }
    return { data, valid: true };
  } catch {
    return { data: {}, valid: false };
  }
}

function isPreCommitTransientNet(err, netMeta) {
  if (netMeta.isTimeout) return true;
  if (netMeta.code && TRANSIENT_NET_CODES.has(netMeta.code)) return true;
  return /\b(timeout|timed out|ETIMEDOUT|ECONNRESET|ECONNREFUSED|EAI_AGAIN|fetch failed|network error|socket hang up)\b/i.test(
    String(err?.message || err || '')
  );
}

function extractNetMeta(err) {
  const rawCode = typeof err?.code === 'string'
    ? err.code
    : (typeof err?.cause?.code === 'string' ? err.cause.code : null);
  const isTimeout =
    err?.name === 'TimeoutError' ||
    err?.name === 'AbortError' ||
    rawCode === 'ETIMEDOUT' ||
    rawCode === 'UND_ERR_CONNECT_TIMEOUT' ||
    rawCode === 'UND_ERR_HEADERS_TIMEOUT' ||
    rawCode === 'UND_ERR_BODY_TIMEOUT';
  return { code: rawCode, isTimeout };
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
      thumbnailUrl: typeof item.thumbnailUrl === 'string' && item.thumbnailUrl.trim() ? item.thumbnailUrl.trim() : null,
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

async function postGraphForm({ url, params, token, label, fetchImpl, isPublishStep = false, containerId = null }) {
  const stage = isPublishStep ? 'publish' : 'pre_commit';
  let res;
  try {
    res = await fetchImpl(url, { method: 'POST', body: new URLSearchParams(params) });
  } catch (err) {
    const netMeta = extractNetMeta(err);
    const safeMsg = redact(err?.message || err, token);
    if (isPublishStep) {
      if (netMeta.code && PRE_CONNECT_NET_CODES.has(netMeta.code)) {
        throw createMetaPublishError(`${label}: ${safeMsg}`, {
          code: netMeta.code,
          isTimeout: netMeta.isTimeout,
          retryable: true,
          publishStage: 'publish_connect',
          remoteCommitAmbiguous: false,
          containerId,
        });
      }
      throw createMetaPublishError(`${label}: ${safeMsg}`.slice(0, 410) + AMBIGUOUS_PUBLISH_HINT, {
        code: 'META_AMBIGUOUS_PUBLISH',
        isTimeout: netMeta.isTimeout,
        retryable: false,
        publishStage: 'publish',
        remoteCommitAmbiguous: true,
        containerId,
      });
    }
    throw createMetaPublishError(`${label}: ${safeMsg}`, {
      code: netMeta.code,
      isTimeout: netMeta.isTimeout,
      retryable: isPreCommitTransientNet(err, netMeta),
      publishStage: 'pre_commit',
      remoteCommitAmbiguous: false,
      containerId,
    });
  }

  const { data, valid: jsonValid } = await parseJsonSafe(res);
  if (!res.ok || data.error) {
    const httpStatus = Number.isInteger(res?.status) ? res.status : null;
    const metaCode = Number.isInteger(data?.error?.code) ? data.error.code : null;
    const metaSubcode = Number.isInteger(data?.error?.error_subcode) ? data.error.error_subcode : null;
    const baseMsg = `${label} (${res.status}): ${redact(data?.error?.message || res.statusText, token)}`;
    const isRateLimit =
      httpStatus === 429 ||
      (httpStatus !== null && httpStatus < 500 && metaCode !== null && META_RATE_LIMIT_CODES.has(metaCode));
    const isPermanent =
      isPermanentMetaCode(metaCode) ||
      (httpStatus !== null && [400, 401, 403, 404, 409, 422].includes(httpStatus));

    if (isRateLimit) {
      throw createMetaPublishError(baseMsg, {
        httpStatus,
        metaCode,
        metaSubcode,
        retryable: true,
        publishStage: stage,
        remoteCommitAmbiguous: false,
        containerId,
      });
    }
    if (isPermanent) {
      throw createMetaPublishError(baseMsg, {
        httpStatus,
        metaCode,
        metaSubcode,
        retryable: false,
        publishStage: stage,
        remoteCommitAmbiguous: false,
        containerId,
      });
    }
    if (isPublishStep) {
      throw createMetaPublishError(baseMsg.slice(0, 410) + AMBIGUOUS_PUBLISH_HINT, {
        httpStatus,
        metaCode,
        metaSubcode,
        code: 'META_AMBIGUOUS_PUBLISH',
        retryable: false,
        publishStage: 'publish',
        remoteCommitAmbiguous: true,
        containerId,
      });
    }
    throw createMetaPublishError(baseMsg, {
      httpStatus,
      metaCode,
      metaSubcode,
      retryable: httpStatus !== null && httpStatus >= 500 && httpStatus <= 599,
      publishStage: 'pre_commit',
      remoteCommitAmbiguous: false,
      containerId,
    });
  }

  if (isPublishStep && !jsonValid) {
    throw createMetaPublishError(
      `${label}: Respons JSON tidak valid setelah publish dikirim${AMBIGUOUS_PUBLISH_HINT}`,
      {
        httpStatus: Number.isInteger(res?.status) ? res.status : null,
        code: 'META_AMBIGUOUS_PUBLISH',
        retryable: false,
        publishStage: 'publish',
        remoteCommitAmbiguous: true,
        containerId,
      }
    );
  }
  return data;
}

function assertPublishedId(publishedId, { label, containerId = null } = {}) {
  if (publishedId) return publishedId;
  throw createMetaPublishError(
    `${label}: Meta belum mengembalikan ID.${AMBIGUOUS_PUBLISH_HINT}`,
    {
      code: 'META_MISSING_EXTERNAL_ID',
      retryable: false,
      publishStage: 'publish',
      remoteCommitAmbiguous: true,
      containerId,
    }
  );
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
    let res;
    try {
      res = await fetchImpl(statusUrl, { method: 'GET' });
    } catch (err) {
      const netMeta = extractNetMeta(err);
      throw createMetaPublishError(`${platformLabel} status error: ${redact(err?.message || err, token)}`, {
        code: netMeta.code,
        isTimeout: netMeta.isTimeout,
        retryable: isPreCommitTransientNet(err, netMeta),
        publishStage: 'pre_commit',
        remoteCommitAmbiguous: false,
      });
    }
    const { data } = await parseJsonSafe(res);
    if (!res.ok || data.error) {
      const httpStatus = Number.isInteger(res?.status) ? res.status : null;
      const metaCode = Number.isInteger(data?.error?.code) ? data.error.code : null;
      const metaSubcode = Number.isInteger(data?.error?.error_subcode) ? data.error.error_subcode : null;
      const isTransient =
        httpStatus === 429 ||
        (httpStatus !== null && httpStatus >= 500 && httpStatus <= 599) ||
        (metaCode !== null && META_RATE_LIMIT_CODES.has(metaCode));
      throw createMetaPublishError(
        `${platformLabel} status error (${res.status}): ${redact(data?.error?.message || res.statusText, token)}`,
        {
          httpStatus,
          metaCode,
          metaSubcode,
          retryable: isTransient && !isPermanentMetaCode(metaCode),
          publishStage: 'pre_commit',
          remoteCommitAmbiguous: false,
        }
      );
    }
    const status = String(data[statusField] || data.status || '').toUpperCase();
    lastStatus = status || 'UNKNOWN';
    if (status === 'FINISHED' || status === 'PUBLISHED') {
      return { status, raw: data };
    }
    if (status === 'ERROR' || status === 'EXPIRED') {
      const detail = data.error_message || data.status || status;
      throw createMetaPublishError(`${platformLabel} pemrosesan video gagal (${status}): ${redact(detail, token)}`, {
        retryable: false,
        publishStage: 'pre_commit',
        remoteCommitAmbiguous: false,
      });
    }
    if (attempt < maxPollAttempts - 1 && pollIntervalMs > 0) {
      await sleepImpl(pollIntervalMs);
    }
  }
  throw createMetaPublishError(
    `${platformLabel} timeout menunggu pemrosesan video (status terakhir: ${lastStatus}).`,
    { code: 'META_POLL_TIMEOUT', isTimeout: true, retryable: true, publishStage: 'pre_commit', remoteCommitAmbiguous: false }
  );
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
  postFormat = 'auto',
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
  const format = ['auto', 'feed', 'carousel', 'stories'].includes(String(postFormat || '').toLowerCase())
    ? String(postFormat).toLowerCase()
    : 'auto';
  const items = normalizeMediaItems({ mediaItems, mediaUrls });
  const videoItem = items.find((i) => i.kind === 'video') || null;
  const imageItem = items.find((i) => i.kind === 'image') || null;

  if (platform === 'facebook') {
    if (format === 'carousel') {
      throw new Error('Facebook Page belum mendukung format Carousel live.');
    }
    if (format === 'stories') {
      if (items.length !== 1) {
        throw new Error('Facebook Page Stories wajib menggunakan tepat 1 media (foto atau video).');
      }
      const item = items[0];
      assertHttpsMediaUrl(item.url, 'Facebook Page Story');

      if (item.kind === 'image') {
        const photoData = await postGraphForm({
          url: `https://graph.facebook.com/${ver}/${encodeURIComponent(accountId)}/photos`,
          params: { url: item.url, published: 'false', access_token: token },
          token,
          label: 'Meta FB story photo upload error',
          fetchImpl,
        });
        if (!photoData.id) {
          throw new Error('Meta FB story photo upload tidak mengembalikan photo ID.');
        }
        const storyData = await postGraphForm({
          url: `https://graph.facebook.com/${ver}/${encodeURIComponent(accountId)}/photo_stories`,
          params: { photo_id: String(photoData.id), access_token: token },
          token,
          label: 'Meta FB photo_stories error',
          fetchImpl,
          isPublishStep: true,
          containerId: String(photoData.id),
        });
        const publishedId = assertPublishedId(String(storyData.post_id || storyData.id || ''), {
          label: 'Meta FB photo_stories',
          containerId: String(photoData.id),
        });
        return {
          externalId: publishedId,
          response: {
            id: storyData.id || publishedId,
            postId: storyData.post_id || null,
            photoId: String(photoData.id),
            platform: 'facebook',
            mediaKind: 'stories',
            postFormat: 'stories',
            itemKind: 'image',
            endpoint: 'photo_stories',
            firstComment: { posted: false, skipped: true },
          },
        };
      }

      // Facebook Page Video Story (3-phase upload_phase start -> rupload file_url -> finish)
      const startData = await postGraphForm({
        url: `https://graph.facebook.com/${ver}/${encodeURIComponent(accountId)}/video_stories`,
        params: { upload_phase: 'start', access_token: token },
        token,
        label: 'Meta FB video_stories start error',
        fetchImpl,
      });
      if (!startData.video_id || !startData.upload_url) {
        throw new Error('Meta FB video_stories start tidak mengembalikan video_id atau upload_url.');
      }
      assertHttpsMediaUrl(String(startData.upload_url), 'Meta FB video_stories upload_url');
      let uploadRes;
      try {
        uploadRes = await fetchImpl(String(startData.upload_url), {
          method: 'POST',
          headers: {
            Authorization: `OAuth ${token}`,
            file_url: item.url,
          },
        });
      } catch (err) {
        const netMeta = extractNetMeta(err);
        throw createMetaPublishError(`Meta FB video_stories upload error: ${redact(err?.message || err, token)}`, {
          code: netMeta.code,
          isTimeout: netMeta.isTimeout,
          retryable: isPreCommitTransientNet(err, netMeta),
          publishStage: 'pre_commit',
          remoteCommitAmbiguous: false,
          containerId: String(startData.video_id),
        });
      }
      const { data: uploadData } = await parseJsonSafe(uploadRes);
      if (!uploadRes.ok || uploadData.error) {
        const httpStatus = Number.isInteger(uploadRes?.status) ? uploadRes.status : null;
        const metaCode = Number.isInteger(uploadData?.error?.code) ? uploadData.error.code : null;
        const metaSubcode = Number.isInteger(uploadData?.error?.error_subcode) ? uploadData.error.error_subcode : null;
        const isRateLimit =
          httpStatus === 429 ||
          (httpStatus !== null && httpStatus < 500 && metaCode !== null && META_RATE_LIMIT_CODES.has(metaCode));
        const isPermanent =
          isPermanentMetaCode(metaCode) ||
          (httpStatus !== null && [400, 401, 403, 404, 409, 422].includes(httpStatus));
        throw createMetaPublishError(
          `Meta FB video_stories upload error (${uploadRes.status}): ${redact(uploadData?.error?.message || uploadData?.debug_info?.message || uploadRes.statusText, token)}`,
          {
            httpStatus,
            metaCode,
            metaSubcode,
            retryable: isRateLimit
              ? true
              : (isPermanent ? false : (httpStatus !== null && httpStatus >= 500 && httpStatus <= 599)),
            publishStage: 'pre_commit',
            remoteCommitAmbiguous: false,
            containerId: String(startData.video_id),
          }
        );
      }
      const finishData = await postGraphForm({
        url: `https://graph.facebook.com/${ver}/${encodeURIComponent(accountId)}/video_stories`,
        params: { upload_phase: 'finish', video_id: String(startData.video_id), access_token: token },
        token,
        label: 'Meta FB video_stories finish error',
        fetchImpl,
        isPublishStep: true,
        containerId: String(startData.video_id),
      });
      const publishedId = assertPublishedId(
        String(finishData.post_id || finishData.id || (finishData.success === true ? startData.video_id : '')),
        {
          label: 'Meta FB video_stories finish',
          containerId: String(startData.video_id),
        }
      );
      return {
        externalId: publishedId,
        response: {
          id: finishData.id || String(startData.video_id),
          postId: finishData.post_id || null,
          videoId: String(startData.video_id),
          platform: 'facebook',
          mediaKind: 'stories',
          postFormat: 'stories',
          itemKind: 'video',
          endpoint: 'video_stories',
          firstComment: { posted: false, skipped: true },
        },
      };
    }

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

    const data = await postGraphForm({
      url: endpoint,
      params: bodyParams,
      token,
      label: 'Meta FB error',
      fetchImpl,
      isPublishStep: true,
    });
    const publishedId = assertPublishedId(String(data.post_id || data.id || ''), {
      label: 'Meta FB publish',
    });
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
    const createUrl = `https://graph.facebook.com/${ver}/${encodeURIComponent(accountId)}/media`;
    const pubUrl = `https://graph.facebook.com/${ver}/${encodeURIComponent(accountId)}/media_publish`;

    if (format === 'carousel') {
      if (items.length < 2 || items.length > 10) {
        throw new Error('Instagram Carousel membutuhkan 2 hingga 10 media.');
      }
      const childIds = [];
      for (const item of items) {
        assertHttpsMediaUrl(item.url, 'Instagram Carousel Item');
        const childParams = { is_carousel_item: 'true', access_token: token };
        if (item.kind === 'video') {
          childParams.media_type = 'VIDEO';
          childParams.video_url = item.url;
        } else {
          childParams.image_url = item.url;
        }
        const childData = await postGraphForm({
          url: createUrl,
          params: childParams,
          token,
          label: 'Meta IG carousel item error',
          fetchImpl,
        });
        if (!childData.id) {
          throw new Error('Meta IG carousel item tidak mengembalikan container ID.');
        }
        if (item.kind === 'video') {
          const childStatusUrl = `https://graph.facebook.com/${ver}/${encodeURIComponent(childData.id)}?fields=status_code,status&access_token=${encodeURIComponent(token)}`;
          await pollContainerStatus({
            statusUrl: childStatusUrl,
            statusField: 'status_code',
            token,
            fetchImpl,
            pollIntervalMs,
            maxPollAttempts,
            sleepImpl,
            platformLabel: 'Meta IG Carousel Video',
          });
        }
        childIds.push(String(childData.id));
      }

      const parentData = await postGraphForm({
        url: createUrl,
        params: {
          media_type: 'CAROUSEL',
          children: childIds.join(','),
          caption,
          access_token: token,
        },
        token,
        label: 'Meta IG carousel container error',
        fetchImpl,
      });
      if (!parentData.id) {
        throw new Error('Meta IG carousel parent container tidak mengembalikan ID.');
      }
      const parentStatusUrl = `https://graph.facebook.com/${ver}/${encodeURIComponent(parentData.id)}?fields=status_code,status&access_token=${encodeURIComponent(token)}`;
      const polled = await pollContainerStatus({
        statusUrl: parentStatusUrl,
        statusField: 'status_code',
        token,
        fetchImpl,
        pollIntervalMs,
        maxPollAttempts,
        sleepImpl,
        platformLabel: 'Meta IG Carousel',
      });
      const pData = await postGraphForm({
        url: pubUrl,
        params: { creation_id: String(parentData.id), access_token: token },
        token,
        label: 'Meta IG publish error',
        fetchImpl,
        isPublishStep: true,
        containerId: String(parentData.id),
      });
      const publishedId = assertPublishedId(String(pData.id || ''), {
        label: 'Meta IG carousel publish',
        containerId: String(parentData.id),
      });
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
          containerId: String(parentData.id),
          childContainerIds: childIds,
          containerStatus: polled.status,
          platform: 'instagram',
          mediaKind: 'carousel',
          postFormat: 'carousel',
          itemCount: childIds.length,
          firstComment: commentRes,
        },
      };
    }

    if (format === 'stories') {
      if (items.length !== 1) {
        throw new Error('Instagram Stories wajib menggunakan tepat 1 media (foto atau video).');
      }
      const item = items[0];
      assertHttpsMediaUrl(item.url, 'Instagram Story');
      const storyParams = { media_type: 'STORIES', access_token: token };
      if (item.kind === 'video') {
        storyParams.video_url = item.url;
      } else {
        storyParams.image_url = item.url;
      }
      const cData = await postGraphForm({
        url: createUrl,
        params: storyParams,
        token,
        label: 'Meta IG story container error',
        fetchImpl,
      });
      if (!cData.id) {
        throw new Error('Meta IG story container tidak mengembalikan ID.');
      }
      let containerStatus = 'SKIPPED';
      if (item.kind === 'video') {
        const statusUrl = `https://graph.facebook.com/${ver}/${encodeURIComponent(cData.id)}?fields=status_code,status&access_token=${encodeURIComponent(token)}`;
        const polled = await pollContainerStatus({
          statusUrl,
          statusField: 'status_code',
          token,
          fetchImpl,
          pollIntervalMs,
          maxPollAttempts,
          sleepImpl,
          platformLabel: 'Meta IG Story Video',
        });
        containerStatus = polled.status;
      }
      const pData = await postGraphForm({
        url: pubUrl,
        params: { creation_id: String(cData.id), access_token: token },
        token,
        label: 'Meta IG publish error',
        fetchImpl,
        isPublishStep: true,
        containerId: String(cData.id),
      });
      const publishedId = assertPublishedId(String(pData.id || ''), {
        label: 'Meta IG story publish',
        containerId: String(cData.id),
      });
      return {
        externalId: publishedId,
        response: {
          id: pData.id,
          containerId: String(cData.id),
          containerStatus,
          platform: 'instagram',
          mediaKind: 'stories',
          postFormat: 'stories',
          itemKind: item.kind,
          firstComment: { posted: false, skipped: true },
        },
      };
    }

    const primary = videoItem || imageItem;
    if (!primary) {
      throw new Error(
        'Instagram Graph API membutuhkan URL media publik HTTPS (isi PUBLIC_BASE_URL di .env atau gunakan mode Webhook n8n).'
      );
    }
    assertHttpsMediaUrl(primary.url, 'Instagram');

    const isReel = primary.kind === 'video';
    const createParams = { caption, access_token: token };
    let usedCoverUrl = false;
    let usedAutoThumbnail = false;

    if (isReel) {
      createParams.media_type = 'REELS';
      createParams.video_url = primary.url;
      createParams.share_to_feed = 'true';
      if (imageItem) {
        assertHttpsMediaUrl(imageItem.url, 'Instagram Reels Cover');
        createParams.cover_url = imageItem.url;
        usedCoverUrl = true;
      } else if (primary.thumbnailUrl) {
        assertHttpsMediaUrl(primary.thumbnailUrl, 'Instagram Reels Auto Cover');
        createParams.cover_url = primary.thumbnailUrl;
        usedCoverUrl = true;
        usedAutoThumbnail = true;
      }
    } else {
      createParams.image_url = primary.url;
    }

    const cData = await postGraphForm({
      url: createUrl,
      params: createParams,
      token,
      label: 'Meta IG container error',
      fetchImpl,
    });
    if (!cData.id) {
      throw new Error('Meta IG container tidak mengembalikan ID.');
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

    const pData = await postGraphForm({
      url: pubUrl,
      params: { creation_id: String(cData.id), access_token: token },
      token,
      label: 'Meta IG publish error',
      fetchImpl,
      isPublishStep: true,
      containerId: String(cData.id),
    });

    const publishedId = assertPublishedId(String(pData.id || ''), {
      label: 'Meta IG publish',
      containerId: String(cData.id),
    });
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
        usedCoverUrl,
        ...(usedAutoThumbnail ? { usedAutoThumbnail: true } : {}),
        firstComment: commentRes,
      },
    };
  }

  if (platform === 'threads') {
    const createUrl = `https://graph.threads.net/v1.0/${encodeURIComponent(accountId)}/threads`;
    const pubUrl = `https://graph.threads.net/v1.0/${encodeURIComponent(accountId)}/threads_publish`;

    if (format === 'stories') {
      throw new Error('Threads belum mendukung format Stories.');
    }

    if (format === 'carousel') {
      if (items.length < 2 || items.length > 20) {
        throw new Error('Threads Carousel membutuhkan 2 hingga 20 media.');
      }
      const childIds = [];
      for (const item of items) {
        assertHttpsMediaUrl(item.url, 'Threads Carousel Item');
        const childParams = { is_carousel_item: 'true', access_token: token };
        if (item.kind === 'video') {
          childParams.media_type = 'VIDEO';
          childParams.video_url = item.url;
        } else {
          childParams.media_type = 'IMAGE';
          childParams.image_url = item.url;
        }
        const childData = await postGraphForm({
          url: createUrl,
          params: childParams,
          token,
          label: 'Threads carousel item error',
          fetchImpl,
        });
        if (!childData.id) {
          throw new Error('Threads carousel item tidak mengembalikan container ID.');
        }
        if (item.kind === 'video') {
          const childStatusUrl = `https://graph.threads.net/v1.0/${encodeURIComponent(childData.id)}?fields=status,error_message&access_token=${encodeURIComponent(token)}`;
          await pollContainerStatus({
            statusUrl: childStatusUrl,
            statusField: 'status',
            token,
            fetchImpl,
            pollIntervalMs,
            maxPollAttempts,
            sleepImpl,
            platformLabel: 'Threads Carousel Video',
          });
        }
        childIds.push(String(childData.id));
      }

      const parentData = await postGraphForm({
        url: createUrl,
        params: {
          media_type: 'CAROUSEL',
          children: childIds.join(','),
          text: caption,
          access_token: token,
        },
        token,
        label: 'Threads carousel container error',
        fetchImpl,
      });
      if (!parentData.id) {
        throw new Error('Threads carousel parent container tidak mengembalikan ID.');
      }
      const parentStatusUrl = `https://graph.threads.net/v1.0/${encodeURIComponent(parentData.id)}?fields=status,error_message&access_token=${encodeURIComponent(token)}`;
      const polled = await pollContainerStatus({
        statusUrl: parentStatusUrl,
        statusField: 'status',
        token,
        fetchImpl,
        pollIntervalMs,
        maxPollAttempts,
        sleepImpl,
        platformLabel: 'Threads Carousel',
      });
      const pData = await postGraphForm({
        url: pubUrl,
        params: { creation_id: String(parentData.id), access_token: token },
        token,
        label: 'Threads publish error',
        fetchImpl,
        isPublishStep: true,
        containerId: String(parentData.id),
      });
      const publishedId = assertPublishedId(String(pData.id || ''), {
        label: 'Threads carousel publish',
        containerId: String(parentData.id),
      });
      return {
        externalId: publishedId,
        response: {
          id: pData.id,
          containerId: String(parentData.id),
          childContainerIds: childIds,
          containerStatus: polled.status,
          platform: 'threads',
          mediaKind: 'carousel',
          postFormat: 'carousel',
          itemCount: childIds.length,
        },
      };
    }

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

    const cData = await postGraphForm({
      url: createUrl,
      params: createParams,
      token,
      label: 'Threads container error',
      fetchImpl,
    });
    if (!cData.id) {
      throw new Error('Threads container tidak mengembalikan ID.');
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

    const pData = await postGraphForm({
      url: pubUrl,
      params: { creation_id: String(cData.id), access_token: token },
      token,
      label: 'Threads publish error',
      fetchImpl,
      isPublishStep: true,
      containerId: String(cData.id),
    });
    const publishedId = assertPublishedId(String(pData.id || ''), {
      label: 'Threads publish',
      containerId: String(cData.id),
    });
    return {
      externalId: publishedId,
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
