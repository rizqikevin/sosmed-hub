'use strict';

const crypto = require('node:crypto');
const { getPlatform } = require('./platforms');
const { normalizeBaseUrl } = require('./media');

const TEMPLATE_KINDS = ['caption', 'hook', 'cta', 'hashtags', 'first_comment'];
const SLUG_REGEX = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const RESERVED_SLUGS = new Set(['api', 'auth', 'login', 'logout', 'admin', 'health', 'assets', 'static', 'react']);

function normalizePlatform(raw) {
  const value = String(raw || 'all').trim().toLowerCase();
  if (!value || value === 'all') return 'all';
  return getPlatform(value) ? value : null;
}

function normalizeTags(raw) {
  if (Array.isArray(raw)) {
    return [...new Set(raw.map((t) => String(t).trim()).filter(Boolean))].slice(0, 12);
  }
  if (typeof raw === 'string') {
    return [...new Set(raw.split(',').map((t) => t.trim()).filter(Boolean))].slice(0, 12);
  }
  return [];
}

function normalizeTemplateInput(body = {}, existing = null) {
  const kind = body.kind !== undefined
    ? String(body.kind || '').trim().toLowerCase()
    : (existing?.kind || 'caption');
  if (!TEMPLATE_KINDS.includes(kind)) {
    return { ok: false, error: `Tipe template tidak valid. Pilihan: ${TEMPLATE_KINDS.join(', ')}.` };
  }

  const name = body.name !== undefined
    ? String(body.name || '').trim().slice(0, 100)
    : (existing?.name || '');
  if (!name) return { ok: false, error: 'Nama template wajib diisi.' };

  const niche = body.niche !== undefined
    ? (String(body.niche || '').trim().slice(0, 60) || 'Umum')
    : (existing?.niche || 'Umum');

  const platformRaw = body.platform !== undefined ? body.platform : (existing?.platform || 'all');
  const platform = normalizePlatform(platformRaw);
  if (!platform) return { ok: false, error: 'Platform template tidak valid.' };

  const content = body.content !== undefined
    ? String(body.content || '')
    : (existing?.content || '');
  if (!content.trim()) return { ok: false, error: 'Isi template wajib diisi.' };
  if (content.length > 10000) return { ok: false, error: 'Isi template maksimal 10.000 karakter.' };

  const tags = body.tags !== undefined
    ? normalizeTags(body.tags)
    : (() => {
        try {
          const parsed = JSON.parse(existing?.tags_json || '[]');
          return Array.isArray(parsed) ? parsed : [];
        } catch {
          return [];
        }
      })();

  return {
    ok: true,
    value: {
      kind,
      name,
      niche,
      platform,
      content,
      tags,
      tagsJson: JSON.stringify(tags),
    },
  };
}

function formatTemplateRow(row) {
  let tags = [];
  try {
    const parsed = JSON.parse(row.tags_json || '[]');
    if (Array.isArray(parsed)) tags = parsed;
  } catch {
    tags = [];
  }
  return {
    id: row.id,
    kind: row.kind,
    name: row.name,
    niche: row.niche || 'Umum',
    platform: row.platform || 'all',
    content: row.content,
    tags,
    usageCount: Number(row.usage_count || 0),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function validateTargetUrl(raw) {
  const text = String(raw || '').trim();
  if (!text) return { ok: false, error: 'URL tujuan wajib diisi.' };
  let parsed;
  try {
    parsed = new URL(text);
  } catch {
    return { ok: false, error: 'URL tujuan tidak valid. Gunakan format lengkap seperti https://contoh.com/produk.' };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, error: 'URL tujuan hanya mendukung protokol http:// atau https://.' };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: 'URL tujuan tidak boleh berisi kredensial username/password.' };
  }
  return { ok: true, url: parsed.toString() };
}

function slugify(input) {
  return String(input || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^[-_]+|[-_]+$/g, '')
    .slice(0, 64);
}

function normalizeSlug(raw, fallbackLabel = '') {
  const candidate = raw !== undefined && String(raw).trim() !== ''
    ? String(raw).trim().toLowerCase()
    : (slugify(fallbackLabel) || `link-${crypto.randomBytes(3).toString('hex')}`);

  if (!SLUG_REGEX.test(candidate)) {
    return {
      ok: false,
      error: 'Slug hanya boleh huruf kecil, angka, strip (-), atau underscore (_), diawali huruf/angka (maks 64 karakter).',
    };
  }
  if (RESERVED_SLUGS.has(candidate)) {
    return { ok: false, error: `Slug "${candidate}" dicadangkan oleh sistem.` };
  }
  return { ok: true, slug: candidate };
}

function buildUtmUrl(targetUrl, utm = {}) {
  const check = validateTargetUrl(targetUrl);
  if (!check.ok) return check;
  const parsed = new URL(check.url);
  const mapping = [
    ['utm_source', utm.utmSource],
    ['utm_medium', utm.utmMedium],
    ['utm_campaign', utm.utmCampaign],
    ['utm_content', utm.utmContent],
  ];
  for (const [param, rawVal] of mapping) {
    const clean = String(rawVal || '').trim().slice(0, 120);
    if (clean) {
      parsed.searchParams.set(param, clean);
    }
  }
  return { ok: true, url: parsed.toString() };
}

function normalizeLinkInput(body = {}, existing = null) {
  const label = body.label !== undefined
    ? String(body.label || '').trim().slice(0, 120)
    : (existing?.label || '');
  if (!label) return { ok: false, error: 'Label link wajib diisi.' };

  const targetUrlRaw = body.targetUrl !== undefined ? body.targetUrl : (existing?.target_url || '');
  const targetChk = validateTargetUrl(targetUrlRaw);
  if (!targetChk.ok) return targetChk;

  const slugChk = body.slug !== undefined
    ? normalizeSlug(body.slug, label)
    : (existing ? { ok: true, slug: existing.slug } : normalizeSlug('', label));
  if (!slugChk.ok) return slugChk;

  const niche = body.niche !== undefined
    ? (String(body.niche || '').trim().slice(0, 60) || 'Umum')
    : (existing?.niche || 'Umum');

  const utmSource = body.utmSource !== undefined
    ? String(body.utmSource || '').trim().slice(0, 120)
    : (existing?.utm_source || '');
  const utmMedium = body.utmMedium !== undefined
    ? String(body.utmMedium || '').trim().slice(0, 120)
    : (existing?.utm_medium || '');
  const utmCampaign = body.utmCampaign !== undefined
    ? String(body.utmCampaign || '').trim().slice(0, 120)
    : (existing?.utm_campaign || '');
  const utmContent = body.utmContent !== undefined
    ? String(body.utmContent || '').trim().slice(0, 120)
    : (existing?.utm_content || '');

  const finalChk = buildUtmUrl(targetChk.url, { utmSource, utmMedium, utmCampaign, utmContent });
  if (!finalChk.ok) return finalChk;

  const active = body.active !== undefined ? (body.active ? 1 : 0) : (existing ? existing.active : 1);

  return {
    ok: true,
    value: {
      slug: slugChk.slug,
      label,
      niche,
      targetUrl: targetChk.url,
      utmSource,
      utmMedium,
      utmCampaign,
      utmContent,
      finalUrl: finalChk.url,
      active,
    },
  };
}

function getPublicOrigin(config) {
  if (!config?.publicBaseUrl) return null;
  const chk = normalizeBaseUrl(config.publicBaseUrl, { requireHttps: true, allowLocal: false });
  return chk.ok ? chk.origin : null;
}

function formatLinkRow(row, config = null) {
  const shortPath = `/r/${row.slug}`;
  const origin = getPublicOrigin(config);
  return {
    id: row.id,
    slug: row.slug,
    label: row.label,
    niche: row.niche || 'Umum',
    targetUrl: row.target_url,
    utmSource: row.utm_source || '',
    utmMedium: row.utm_medium || '',
    utmCampaign: row.utm_campaign || '',
    utmContent: row.utm_content || '',
    finalUrl: row.final_url,
    shortPath,
    shortUrl: origin ? `${origin}${shortPath}` : shortPath,
    clickCount: Number(row.click_count || 0),
    lastClickedAt: row.last_clicked_at || null,
    active: Boolean(row.active),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function isValidPublicSlug(slug) {
  return SLUG_REGEX.test(String(slug || '')) && !RESERVED_SLUGS.has(String(slug || ''));
}

module.exports = {
  TEMPLATE_KINDS,
  SLUG_REGEX,
  RESERVED_SLUGS,
  normalizePlatform,
  normalizeTemplateInput,
  formatTemplateRow,
  validateTargetUrl,
  normalizeSlug,
  buildUtmUrl,
  normalizeLinkInput,
  formatLinkRow,
  isValidPublicSlug,
};
