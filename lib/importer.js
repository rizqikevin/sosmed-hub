'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { saveMediaBuffer } = require('./media');

const ALLOWED_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.mp4', '.mov']);

function walkReadyFolders(baseDir, currentDir, depth, results) {
  if (depth > 4 || results.length >= 40) return;
  let entries;
  try {
    entries = fs.readdirSync(currentDir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
    const full = path.join(currentDir, entry.name);
    if (entry.name.toLowerCase() === 'siap upload') {
      const files = fs.readdirSync(full, { withFileTypes: true }).filter((f) => f.isFile() && !f.name.startsWith('.'));
      const captionFile = files.find((f) => /^caption\.txt$/i.test(f.name));
      const mediaFiles = files
        .filter((f) => ALLOWED_EXTENSIONS.has(path.extname(f.name).toLowerCase()))
        .map((f) => {
          const fp = path.join(full, f.name);
          const stat = fs.statSync(fp);
          return {
            name: f.name,
            sizeBytes: stat.size,
            relPath: path.relative(baseDir, fp),
            isCover: /cover|thumb|sampul/i.test(f.name),
          };
        });
      let captionPreview = '';
      if (captionFile) {
        try {
          captionPreview = fs.readFileSync(path.join(full, captionFile.name), 'utf8').slice(0, 220);
        } catch {
          captionPreview = '';
        }
      }
      results.push({
        relFolder: path.relative(baseDir, full),
        episodeName: path.basename(currentDir),
        hasCaption: Boolean(captionFile),
        captionPreview,
        mediaCount: mediaFiles.length,
        mediaFiles,
      });
    } else {
      walkReadyFolders(baseDir, full, depth + 1, results);
    }
  }
}

function scanReadyBundles(config) {
  const baseDir = path.resolve(config.importBaseDir);
  if (!fs.existsSync(baseDir)) {
    return { baseDir, exists: false, bundles: [] };
  }
  const bundles = [];
  walkReadyFolders(baseDir, baseDir, 0, bundles);
  return { baseDir, exists: true, bundles };
}

function httpError(message, statusCode) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

function readSafeBundle(db, config, relFolder) {
  if (!relFolder || typeof relFolder !== 'string') {
    throw httpError('Path folder tidak valid.', 400);
  }
  const baseDir = fs.existsSync(config.importBaseDir)
    ? fs.realpathSync(path.resolve(config.importBaseDir))
    : path.resolve(config.importBaseDir);
  const resolved = path.resolve(baseDir, relFolder);
  if (!resolved.startsWith(baseDir + path.sep)) {
    throw httpError('Akses path di luar folder impor yang diizinkan ditolak.', 403);
  }
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
    throw httpError('Folder Siap Upload tidak ditemukan.', 404);
  }
  const realResolved = fs.realpathSync(resolved);
  if (!realResolved.startsWith(baseDir + path.sep)) {
    throw httpError('Akses symlink di luar folder impor yang diizinkan ditolak.', 403);
  }
  const files = fs.readdirSync(resolved, { withFileTypes: true }).filter((f) => f.isFile() && !f.name.startsWith('.'));
  let caption = '';
  const captionFile = files.find((f) => /^caption\.txt$/i.test(f.name));
  if (captionFile) {
    caption = fs.readFileSync(path.join(resolved, captionFile.name), 'utf8').trim();
  }

  const importedMedia = [];
  const mediaCandidates = files.filter((f) => ALLOWED_EXTENSIONS.has(path.extname(f.name).toLowerCase()));
  // Import cover/image first, skip oversized videos (> maxUploadBytes) gracefully
  const skipped = [];
  for (const mf of mediaCandidates) {
    const fp = path.join(resolved, mf.name);
    const stat = fs.statSync(fp);
    if (stat.size > config.maxUploadBytes) {
      skipped.push(`${mf.name} (terlalu besar: ${Math.round(stat.size / (1024 * 1024))} MB)`);
      continue;
    }
    const buf = fs.readFileSync(fp);
    try {
      const { asset } = saveMediaBuffer(db, config, {
        buffer: buf,
        originalName: mf.name,
        tags: ['siap-upload'],
      });
      importedMedia.push(asset);
    } catch (err) {
      skipped.push(`${mf.name} (${err.message})`);
    }
  }

  return {
    title: path.basename(path.dirname(resolved)),
    caption,
    sourceRef: path.relative(baseDir, resolved),
    media: importedMedia,
    skipped,
  };
}

module.exports = {
  scanReadyBundles,
  readSafeBundle,
};
