'use strict';

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..', '..');

function loadEnvValue(filePath, key) {
  if (!fs.existsSync(filePath)) return '';
  const content = fs.readFileSync(filePath, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    if (line.slice(0, eq).trim() !== key) continue;
    return line.slice(eq + 1).trim().replace(/^["']|["']$/g, '');
  }
  return '';
}

const args = process.argv.slice(2);
const verifyOnly = args.includes('--verify-only');
const urlArg = args.find((a) => a.startsWith('http://') || a.startsWith('https://'));
const platArgIdx = args.indexOf('--platform');
const platform = platArgIdx >= 0 && args[platArgIdx + 1] ? args[platArgIdx + 1] : 'instagram';

const defaultHost = process.env.N8N_HOST || '127.0.0.1';
const defaultPort =
  process.env.N8N_PORT || loadEnvValue(path.join(rootDir, 'n8n', '.env'), 'N8N_PORT') || '5678';
const targetUrl =
  urlArg || process.env.N8N_TEST_WEBHOOK_URL || `http://${defaultHost}:${defaultPort}/webhook/sosmedhub`;

const secret =
  process.env.WEBHOOK_SECRET ||
  loadEnvValue(path.join(rootDir, '.env'), 'WEBHOOK_SECRET') ||
  loadEnvValue(path.join(rootDir, 'n8n', '.env'), 'SOSMEDHUB_WEBHOOK_SECRET');

if (!secret) {
  console.error('GAGAL: WEBHOOK_SECRET / SOSMEDHUB_WEBHOOK_SECRET belum diisi di .env atau n8n/.env.');
  process.exit(1);
}

const payload = {
  idempotencyKey: `test_${Date.now()}`,
  targetId: 'tgt_test_cli',
  postId: 'post_test_cli',
  channelId: `ch_test_${platform}`,
  platform,
  handle: '@test_akun',
  accountExternalId: '',
  title: 'Tes Webhook SosmedHub -> n8n',
  caption: 'Ini pengujian signature HMAC-SHA256 dan routing platform dari CLI.',
  firstComment: '',
  media: [],
  mediaUrls: [],
  localMediaUrls: [],
  scheduledAt: new Date().toISOString(),
};

const body = JSON.stringify(payload);
const sig = crypto.createHmac('sha256', secret).update(body).digest('hex');
const timestamp = String(Math.floor(Date.now() / 1000));

if (verifyOnly) {
  const wfPath = path.join(__dirname, '..', 'workflows', 'sosmedhub-webhook-receiver.json');
  const wf = JSON.parse(fs.readFileSync(wfPath, 'utf8'));
  const verifyNode = wf.nodes.find((n) => n.name === 'Verify HMAC & Idempotency');
  if (!verifyNode) throw new Error('Node Verify HMAC & Idempotency tidak ditemukan.');
  console.log(`OK: Workflow JSON valid (${wf.nodes.length} node), HMAC computed (len=${sig.length}).`);
  process.exit(0);
}

const res = await fetch(targetUrl, {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
    'X-SosmedHub-Event': 'post.publish',
    'X-SosmedHub-Idempotency': payload.idempotencyKey,
    'X-SosmedHub-Timestamp': timestamp,
    'X-SosmedHub-Signature': `sha256=${sig}`,
  },
  body,
});

const text = await res.text();
console.log(`HTTP ${res.status}`);
console.log(text);
process.exit(res.ok ? 0 : 1);
