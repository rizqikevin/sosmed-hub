'use strict';

const { makeId } = require('./db');

// The caller owns the transaction, including any feature-specific metadata.
function insertPost(db, { postId, title, globalCaption, firstComment, pillar, tags, sourceRef, now, mediaIds, preparedTargets }) {
  db.prepare(`
    INSERT INTO posts (id, title, global_caption, first_comment, pillar, tags_json, is_demo, source_ref, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?)
  `).run(postId, title, globalCaption, firstComment, pillar, JSON.stringify(tags), sourceRef, now, now);

  mediaIds.forEach((mid, idx) => {
    db.prepare('INSERT INTO post_media (post_id, media_id, position) VALUES (?, ?, ?)').run(postId, mid, idx);
  });

  const insT = db.prepare(`
    INSERT INTO post_targets (id, post_id, channel_id, caption_override, title_override, first_comment_override, status, scheduled_at, idempotency_key, publish_mode, post_format, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'dry_run', ?, ?, ?)
  `);
  for (const pt of preparedTargets) {
    insT.run(pt.id, postId, pt.channelId, pt.captionOverride, pt.titleOverride, pt.fcOverride, pt.status, pt.scheduledAt, makeId('idem'), pt.postFormat, now, now);
  }
}

module.exports = { insertPost };
