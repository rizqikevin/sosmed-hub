'use strict';

const PLATFORMS = {
  instagram: {
    id: 'instagram',
    label: 'Instagram',
    shortLabel: 'IG',
    color: '#C13584',
    softBg: '#FCEEF5',
    captionLimit: 2200,
    hashtagLimit: 30,
    titleLimit: 0,
    supportsFirstComment: true,
    preferredAspect: '9:16 Reels / 4:5 Feed',
    requiresMedia: true,
    apiSupported: true,
    adapterType: 'meta_ig',
  },
  facebook: {
    id: 'facebook',
    label: 'Facebook Page',
    shortLabel: 'FB',
    color: '#1877F2',
    softBg: '#EAF2FE',
    captionLimit: 63206,
    hashtagLimit: 20,
    titleLimit: 0,
    supportsFirstComment: true,
    preferredAspect: '9:16 Reels / 1:1 Feed',
    requiresMedia: false,
    apiSupported: true,
    adapterType: 'meta_fb',
  },
  tiktok: {
    id: 'tiktok',
    label: 'TikTok',
    shortLabel: 'TT',
    color: '#171614',
    softBg: '#ECEAE5',
    captionLimit: 2200,
    hashtagLimit: 15,
    titleLimit: 0,
    supportsFirstComment: false,
    preferredAspect: '9:16 (1080x1920)',
    requiresMedia: true,
    apiSupported: false, // via webhook / manual upload
    adapterType: 'webhook',
  },
  threads: {
    id: 'threads',
    label: 'Threads',
    shortLabel: 'TH',
    color: '#2A2825',
    softBg: '#EFECE6',
    captionLimit: 500,
    hashtagLimit: 10,
    titleLimit: 0,
    supportsFirstComment: true,
    preferredAspect: '4:5 / 1:1 / Teks',
    requiresMedia: false,
    apiSupported: true,
    adapterType: 'meta_threads',
  },
  youtube: {
    id: 'youtube',
    label: 'YouTube Shorts',
    shortLabel: 'YT',
    color: '#B91C1C',
    softBg: '#FDECEC',
    captionLimit: 5000,
    hashtagLimit: 15,
    titleLimit: 100,
    supportsFirstComment: true,
    preferredAspect: '9:16 (<= 3 menit)',
    requiresMedia: true,
    apiSupported: false, // via webhook / manual upload
    adapterType: 'webhook',
  },
  x: {
    id: 'x',
    label: 'X (Twitter)',
    shortLabel: 'X',
    color: '#1F2937',
    softBg: '#EBEEF2',
    captionLimit: 280,
    hashtagLimit: 5,
    titleLimit: 0,
    supportsFirstComment: true,
    preferredAspect: '16:9 / 1:1 / Teks',
    requiresMedia: false,
    apiSupported: false,
    adapterType: 'webhook',
  },
  linkedin: {
    id: 'linkedin',
    label: 'LinkedIn',
    shortLabel: 'LI',
    color: '#0A66C2',
    softBg: '#E7F2FC',
    captionLimit: 3000,
    hashtagLimit: 8,
    titleLimit: 0,
    supportsFirstComment: true,
    preferredAspect: '4:5 / PDF / Teks',
    requiresMedia: false,
    apiSupported: false,
    adapterType: 'webhook',
  },
};

function getPlatform(id) {
  return PLATFORMS[String(id || '').toLowerCase()] || null;
}

function listPlatforms() {
  return Object.values(PLATFORMS);
}

function countHashtags(text) {
  if (!text || typeof text !== 'string') return 0;
  const matches = text.match(/(?:^|\s)#[a-zA-Z0-9_\u00C0-\u024F]+/g);
  return matches ? matches.length : 0;
}

function hasMarkdownFormatting(text) {
  if (!text || typeof text !== 'string') return false;
  return /\*[^*\n]{1,60}\*/.test(text);
}

/**
 * Validate a post's content for one specific platform.
 * Returns { errors: string[], warnings: string[], charCount, charLimit, hashtagCount }.
 */
function validateForPlatform(platformId, { caption = '', title = '', firstComment = '', mediaCount = 0 } = {}) {
  const spec = getPlatform(platformId);
  if (!spec) {
    return { errors: [`Platform tidak dikenal: ${platformId}`], warnings: [], charCount: 0, charLimit: 0, hashtagCount: 0 };
  }

  const errors = [];
  const warnings = [];
  const text = String(caption ?? '');
  const trimmed = text.trim();
  const cleanTitle = String(title ?? '').trim();
  const charCount = [...text].length; // Unicode codepoint length
  const hashtagCount = countHashtags(text);

  if (!trimmed && mediaCount === 0) {
    errors.push(`${spec.label}: Caption kosong dan tidak ada media.`);
  }
  if (charCount > spec.captionLimit) {
    errors.push(`${spec.label}: Caption melebihi batas (${charCount}/${spec.captionLimit} karakter).`);
  }
  if (spec.titleLimit > 0 && [...cleanTitle].length > spec.titleLimit) {
    errors.push(`${spec.label}: Judul melebihi batas (${[...cleanTitle].length}/${spec.titleLimit} karakter).`);
  }
  if (spec.titleLimit > 0 && !cleanTitle) {
    warnings.push(`${spec.label}: Judul video belum diisi.`);
  }
  if (spec.requiresMedia && mediaCount === 0) {
    warnings.push(`${spec.label}: Belum ada file media (foto/video) terlampir.`);
  }
  if (hashtagCount > spec.hashtagLimit) {
    warnings.push(`${spec.label}: Terlalu banyak hashtag (${hashtagCount}, batas disarankan ${spec.hashtagLimit}).`);
  }
  if (platformId === 'instagram' && hasMarkdownFormatting(text)) {
    warnings.push('Instagram: Tanda *teks* ditampilkan literal sebagai bintang, bukan huruf tebal/miring.');
  }
  if (firstComment && !spec.supportsFirstComment) {
    warnings.push(`${spec.label}: Platform ini tidak mendukung komentar pertama otomatis.`);
  }
  if (firstComment && [...String(firstComment)].length > spec.captionLimit) {
    errors.push(`${spec.label}: Komentar pertama melebihi ${spec.captionLimit} karakter.`);
  }

  return {
    errors,
    warnings,
    charCount,
    charLimit: spec.captionLimit,
    hashtagCount,
  };
}

module.exports = {
  PLATFORMS,
  getPlatform,
  listPlatforms,
  countHashtags,
  hasMarkdownFormatting,
  validateForPlatform,
};
