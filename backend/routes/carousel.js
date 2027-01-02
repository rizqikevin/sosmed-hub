'use strict';

const express = require('express');
const { randomUUID } = require('node:crypto');
const { sendJson, sendError, jsonParser } = require('../http');
const { ask, day, validText } = require('./assistant');
const { generateImage, ImageError, maxImageBytes, readImage } = require('../carousel-image');
const { makeId } = require('../../lib/db');
const { getPlatform, validateForPlatform } = require('../../lib/platforms');
const { saveMediaBuffer, sniffMediaType } = require('../../lib/media');
const { insertPost } = require('../../lib/post-create');

const platforms = new Set(['instagram', 'threads']);
const validId = value => typeof value === 'string' && /^[a-z\d_-]{1,80}$/i.test(value);
const color = value => typeof value === 'string' && /^#[\da-f]{6}$/i.test(value);
const luminance = hex => hex.slice(1).match(/../g).map(value => parseInt(value, 16) / 255)
  .map(value => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4)
  .reduce((sum, value, i) => sum + value * [0.2126, 0.7152, 0.0722][i], 0);

function styleSettings(style) {
  if (!style || ![style.background, style.text, style.accent].every(color) ||
      !['geist', 'serif'].includes(style.font) || !['top', 'split', 'product'].includes(style.layout) ||
      !['1:1', '4:5'].includes(style.ratio) || !Array.isArray(style.references) ||
      style.references.length > 2 || !style.references.every(validId) ||
      new Set(style.references).size !== style.references.length) {
    throw new ImageError(400, 'Palet, font, layout, rasio, atau referensi gaya tidak valid.');
  }
  const contrast = [luminance(style.background), luminance(style.text)].sort((a, b) => b - a);
  if ((contrast[0] + 0.05) / (contrast[1] + 0.05) < 4.5) {
    throw new ImageError(422, 'Gunakan warna teks dan latar dengan kontras minimal 4,5:1.');
  }
  const { background, text, accent, font, layout, ratio, references } = style;
  return { background, text, accent, font, layout, ratio, references };
}

function scriptSlide(slide, requireVisual = true) {
  const visual = slide?.visual ?? '';
  if (!validText(slide?.headline, 55) || !validText(slide.body, 150) || ((requireVisual || visual !== '') && !validText(visual, 500))) {
    throw new ImageError(422, 'Isi setiap judul (maks. 55), naskah (maks. 150), dan arahan gambar (maks. 500).');
  }
  return { headline: slide.headline.trim(), body: slide.body.trim(), visual: visual.trim() };
}

module.exports = function registerCarousel(router, { db, config, fetchImpl = fetch }) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS carousel_research (
      id TEXT PRIMARY KEY, sources TEXT NOT NULL, expires INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS carousel_styles (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, family TEXT NOT NULL,
      version INTEGER NOT NULL, settings TEXT NOT NULL,
      UNIQUE(family, version)
    );
    CREATE TABLE IF NOT EXISTS carousel_drafts (
      id TEXT PRIMARY KEY, post_id TEXT UNIQUE REFERENCES posts(id) ON DELETE SET NULL,
      snapshot TEXT NOT NULL
    );
  `);
  const json = jsonParser('64kb');
  const imageAi = config.imageAi;
  const styleRow = db.prepare('SELECT * FROM carousel_styles WHERE id=?');
  const researchRow = db.prepare('SELECT sources FROM carousel_research WHERE id=? AND expires>?');
  const channelRow = db.prepare('SELECT * FROM channels WHERE id=? AND active=1');
  const previousDraft = db.prepare('SELECT post_id FROM carousel_drafts WHERE id=?');
  const publicStyle = row => ({ id: row.id, name: row.name, version: row.version, settings: JSON.parse(row.settings) });

  function selectedChannel(id, count) {
    const ch = validId(id) && channelRow.get(id);
    if (!ch || !platforms.has(ch.platform)) {
      throw new ImageError(422, 'Pilih channel Instagram atau Threads yang aktif.');
    }
    const platform = getPlatform(ch.platform);
    if (!Number.isInteger(count) || count < 2 || count > platform.maxCarouselItems) {
      throw new ImageError(422, `${platform.label}: pilih 2–${platform.maxCarouselItems} slide.`);
    }
    return { ch, platform };
  }

  function approvedStyle(body) {
    if (!body.styleId) return { settings: styleSettings(body.style) };
    const saved = validId(body.styleId) && styleRow.get(body.styleId);
    if (!saved) throw new ImageError(422, 'Versi profil gaya tidak ditemukan.');
    const profile = publicStyle(saved);
    return { profile, settings: profile.settings };
  }

  const handle = handler => async (req, res) => {
    try {
      return await handler(req, res);
    } catch (error) {
      if (error instanceof ImageError) return sendError(res, error.status, error.message);
      throw error;
    }
  };

  router.get('/api/carousel', (_req, res) => {
    const styles = db.prepare('SELECT * FROM carousel_styles ORDER BY name, version DESC').all();
    return sendJson(res, 200, {
      styles: styles.map(publicStyle),
      edits: Boolean(imageAi.apiKey && imageAi.model && imageAi.edits),
      imageConfigured: Boolean(imageAi.apiKey && imageAi.model),
      limits: Object.fromEntries([...platforms].map(id => [id, getPlatform(id).maxCarouselItems])),
    });
  });

  router.post('/api/carousel/research', json, handle(async (req, res) => {
    const { brief, count, channelId } = req.body || {};
    if (!validText(brief, 3000)) return sendError(res, 400, 'Isi brief carousel (maks. 3000 karakter).');
    const { ch, platform } = selectedChannel(channelId, count);
    const { ai } = config;
    if (!ai.apiKey || !ai.model || !ai.baseUrl) return sendError(res, 503, 'Konfigurasikan AI Asisten di server.');
    let result, script, slides;
    try {
      result = await ask(fetchImpl, ai, { message: brief, carousel: { count, platform: ch.platform, captionLimit: platform.captionLimit } },
        { [ch.platform]: platform.captionLimit }, day(Date.now() + config.tzOffsetMinutes * 60000));
      script = result.carousel;
      if (!result.sources?.length || !validText(script?.title, 180) || !validText(script.caption, 10000) ||
          !Array.isArray(script.slides) || script.slides.length !== count ||
          validateForPlatform(ch.platform, { title: script.title, caption: script.caption, mediaCount: count, postFormat: 'carousel' }).errors.length) {
        throw Error();
      }
      slides = script.slides.map(slide => scriptSlide(slide));
    } catch {
      return sendError(res, 502, 'Asisten gagal menghasilkan naskah lengkap dengan sumber. Periksa akses pencarian atau coba ulang brief.');
    }
    const id = randomUUID();
    db.prepare('DELETE FROM carousel_research WHERE expires<=?').run(Date.now());
    db.prepare('INSERT INTO carousel_research VALUES (?,?,?)')
      .run(id, JSON.stringify(result.sources), Date.now() + 7 * 86400000);
    return sendJson(res, 201, { id, summary: result.reply, sources: result.sources, title: script.title, caption: script.caption, slides });
  }));

  router.post('/api/carousel/styles', json, handle(async (req, res) => {
    const { name, previousId, style, confirmed } = req.body || {};
    if (confirmed !== true || !validText(name, 80)) return sendError(res, 400, 'Konfirmasi desain dan isi nama profil gaya.');
    const settings = styleSettings(style);
    for (const id of settings.references) await readImage(db, config, id);
    const previous = validId(previousId) && styleRow.get(previousId);
    if (previousId && !previous) return sendError(res, 404, 'Profil gaya sebelumnya tidak ditemukan.');
    const id = randomUUID();
    const family = previous?.family || id;
    db.exec('BEGIN IMMEDIATE');
    try {
      const { latest } = db.prepare('SELECT MAX(version) latest FROM carousel_styles WHERE family=?').get(family);
      db.prepare('INSERT INTO carousel_styles VALUES (?,?,?,?,?)')
        .run(id, name.trim(), family, (latest || 0) + 1, JSON.stringify(settings));
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
    return sendJson(res, 201, { profile: publicStyle(styleRow.get(id)) });
  }));

  const parseReference = express.raw({
    type: () => true, inflate: false, limit: Math.min(config.maxUploadBytes, maxImageBytes),
  });
  router.post('/api/carousel/reference', parseReference, handle((req, res) => {
    const buffer = req.body;
    const type = Buffer.isBuffer(buffer) && sniffMediaType(buffer);
    if (!type || !['png', 'jpg', 'webp'].includes(type.ext)) {
      return sendError(res, 415, 'Unggah foto PNG, JPG, atau WebP yang valid.');
    }
    const { asset } = saveMediaBuffer(db, config, {
      buffer, originalName: 'Referensi produk.' + type.ext, tags: ['carousel-ai', 'referensi-produk'],
    });
    return sendJson(res, 201, { id: asset.id, url: '/api/media/' + encodeURIComponent(asset.id) + '/file' });
  }));

  router.post('/api/carousel/image', json, handle(async (req, res) => {
    const body = req.body || {};
    const { visual, direction, editMediaId, anchorMediaId, productMediaId, edit } = body;
    if (!validText(visual, 500) || !validText(direction, 500) ||
        ((editMediaId || productMediaId) && !validText(edit, 500)) ||
        (editMediaId && !validId(editMediaId)) || (productMediaId && !validId(productMediaId)) ||
        (anchorMediaId && !validId(anchorMediaId))) {
      return sendError(res, 400, 'Isi arahan visual dan instruksi edit yang valid.');
    }
    const { settings } = approvedStyle(body);
    const ids = [...new Set([editMediaId, productMediaId, ...settings.references,
      productMediaId ? undefined : anchorMediaId].filter(Boolean))];
    if (ids.length && !imageAi.edits) return sendError(res, 422, 'Edit atau referensi memerlukan IMAGE_AI_EDITS pada provider yang mendukung.');
    const inputs = await Promise.all(ids.map(id => readImage(db, config, id)));
    const prompt = [
      'Create one image for a cohesive social media carousel. Do not add text, typography, lettering, logos or watermarks.',
      productMediaId && `Image ${ids.indexOf(productMediaId) + 1} is the authoritative product photo. Keep the same product model, silhouette, proportions, color, material finish, ports, keyboard and existing markings where visible. Do not invent features or accessories. Change only the requested surroundings, framing or lighting, and keep the whole product visible.`,
      settings.layout === 'product' && 'Use sharp editorial product photography on a clean neutral set. Keep clear negative space. No glow, decorative graphics or heavy gradients.',
      'Keep the main subject in the central area to accommodate cropping.',
      `Palette background ${settings.background}, foreground ${settings.text}, accent ${settings.accent}.`,
      `Shared art direction: ${direction.trim()}. Slide illustration: ${visual.trim()}.`,
      inputs.length && 'Treat additional images as style references only. They do not replace the product.',
      editMediaId && 'Use the first input as the image to edit. Preserve its subject and distinctive physical features.',
      (editMediaId || productMediaId) && `Requested edit: ${edit.trim()}.`,
    ].filter(Boolean).join(' ');
    const { buffer, ext } = await generateImage(imageAi, fetchImpl, { prompt, ratio: settings.ratio, inputs });
    if (buffer.length > config.maxUploadBytes) return sendError(res, 502, 'Gambar provider melebihi batas penyimpanan media.');
    const { asset } = saveMediaBuffer(db, config, { buffer, originalName: 'Ilustrasi carousel AI.' + ext, tags: ['carousel-ai'] });
    return sendJson(res, 201, { id: asset.id, url: '/api/media/' + encodeURIComponent(asset.id) + '/file' });
  }));

  router.post('/api/carousel/draft', json, handle(async (req, res) => {
    const body = req.body || {};
    const { id, channelId, researchId, manual, title, caption, slides, direction, confirmed } = body;
    const authoredManually = manual === true && researchId === undefined;
    if (confirmed !== true || !validId(id) || (!authoredManually && !validId(researchId)) || !Array.isArray(slides) ||
        !validText(title, 180) || !validText(caption, 10000) || !validText(direction, 500)) {
      return sendError(res, 400, 'Tinjau semua slide dan konfirmasi penyimpanan draft.');
    }
    const respondExisting = row => row.post_id
      ? sendJson(res, 200, { postId: row.post_id })
      : sendError(res, 409, 'Draft untuk konfirmasi ini sudah dihapus.');
    const existing = previousDraft.get(id);
    if (existing) return respondExisting(existing);
    const { ch } = selectedChannel(channelId, slides.length);
    const { profile, settings } = approvedStyle(body);
    const research = authoredManually ? null : researchRow.get(researchId, Date.now());
    if (!authoredManually && !research) return sendError(res, 422, 'Riset kedaluwarsa. Jalankan riset ulang sebelum menyimpan.');
    const validation = validateForPlatform(ch.platform, { title, caption, mediaCount: slides.length,
      firstComment: ch.default_first_comment, postFormat: 'carousel' });
    if (validation.errors.length) return sendError(res, 422, validation.errors.join(' '));

    const items = [];
    for (const slide of slides) {
      if (!validId(slide?.mediaId) || !validId(slide.artworkId)) throw new ImageError(422, 'Lengkapi pratinjau dan ilustrasi setiap slide.');
      const script = scriptSlide(slide, false);
      const { productMediaId, imageMode, fit } = slide;
      if ((productMediaId !== undefined && !validId(productMediaId)) ||
          (imageMode !== undefined && !['original', 'ai'].includes(imageMode)) ||
          (fit !== undefined && !['contain', 'cover'].includes(fit)) ||
          (imageMode === 'original' && productMediaId !== slide.artworkId)) {
        throw new ImageError(422, 'Asal atau bingkai gambar slide tidak valid.');
      }
      const { asset, buffer } = await readImage(db, config, slide.mediaId);
      const expectedHeight = settings.ratio === '4:5' ? 1350 : 1080;
      if (asset.mime_type !== 'image/png' || buffer.length < 24 ||
          buffer.toString('ascii', 12, 16) !== 'IHDR' || buffer.readUInt32BE(16) !== 1080 ||
          buffer.readUInt32BE(20) !== expectedHeight) {
        throw new ImageError(422, 'Pratinjau harus berupa PNG 1080 piksel dengan rasio profil gaya.');
      }
      items.push({ ...script, mediaId: slide.mediaId, artworkId: slide.artworkId, productMediaId, imageMode, fit });
    }
    const mediaIds = items.map(item => item.mediaId);
    if (new Set(mediaIds).size !== items.length) throw new ImageError(422, 'Setiap slide harus memiliki gambar hasil render yang berbeda.');
    const now = new Date().toISOString();
    const postId = makeId('post');
    db.exec('BEGIN IMMEDIATE');
    try {
      const concurrent = previousDraft.get(id);
      if (concurrent) {
        db.exec('ROLLBACK');
        return respondExisting(concurrent);
      }
      if (!channelRow.get(channelId) || mediaIds.some(id => !db.prepare('SELECT id FROM media_assets WHERE id=?').get(id))) {
        db.exec('ROLLBACK');
        return sendError(res, 409, 'Channel atau media berubah. Periksa kembali draft.');
      }
      insertPost(db, {
        postId, title: title.trim(), globalCaption: caption.trim(), firstComment: '', pillar: 'Umum', tags: [],
        sourceRef: 'carousel-ai:' + id, now, mediaIds,
        preparedTargets: [{ id: makeId('tgt'), channelId, captionOverride: null, titleOverride: null,
          fcOverride: null, status: 'draft', scheduledAt: null, postFormat: 'carousel' }],
      });
      db.prepare('INSERT INTO carousel_drafts VALUES (?,?,?)').run(id, postId, JSON.stringify({
        style: settings, profile: profile && { id: profile.id, name: profile.name, version: profile.version },
        rendererVersion: settings.layout === 'product' || items.some(item => item.fit) ? 2 : 1,
        direction, slides: items, sources: research ? JSON.parse(research.sources) : [],
      }));
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
    return sendJson(res, 201, { postId });
  }));
};
