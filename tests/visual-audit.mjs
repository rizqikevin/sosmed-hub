'use strict';

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { createApp } = await import('../backend/app.js');
const { fakeGoogle, origin: allowedOrigin, session } = require('./google-helper.js');

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_DIR = path.join(__dirname, 'screenshots');
const CHROME_BIN = process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

// Minimal valid PNG generator (zero deps) so media thumbnails render realistically
function makeSolidPng(width, height, rgb) {
  const [r, g, b] = rgb;
  const crcTable = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    crcTable[i] = c >>> 0;
  }
  const crc32 = (buf) => {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const t = Buffer.from(type, 'ascii');
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const body = Buffer.concat([t, data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body), 0);
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2; // 8-bit RGB
  const row = Buffer.alloc(1 + width * 3);
  row[0] = 0;
  for (let x = 0; x < width; x++) {
    const stripe = x > width * 0.68 && x < width * 0.78;
    row[1 + x * 3] = stripe ? 232 : r;
    row[1 + x * 3 + 1] = stripe ? 100 : g;
    row[1 + x * 3 + 2] = stripe ? 52 : b;
  }
  const raw = Buffer.concat(Array.from({ length: height }, () => row));
  const idat = zlib.deflateSync(raw);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', idat),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function waitForDevToolsPort(userDataDir, timeoutMs = 10000) {
  const portFile = path.join(userDataDir, 'DevToolsActivePort');
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (fs.existsSync(portFile)) {
      const content = fs.readFileSync(portFile, 'utf8').trim();
      const port = Number(content.split('\n')[0]);
      if (port > 0) return port;
    }
    await sleep(100);
  }
  throw new Error('Timed out waiting for Chrome DevToolsActivePort');
}

class CdpClient {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
  }
  async connect() {
    await new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve, { once: true });
      this.ws.addEventListener('error', reject, { once: true });
    });
    this.ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.id) {
        const p = this.pending.get(msg.id);
        if (p) {
          this.pending.delete(msg.id);
          if (msg.error) p.reject(new Error(`${msg.error.message} (${msg.error.code})`));
          else p.resolve(msg.result);
        }
      } else if (msg.method) {
        const arr = this.listeners.get(msg.method);
        if (arr) arr.forEach((fn) => fn(msg.params));
      }
    });
  }
  on(method, fn) {
    if (!this.listeners.has(method)) this.listeners.set(method, []);
    this.listeners.get(method).push(fn);
  }
  send(method, params = {}) {
    const id = this.nextId++;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
    });
  }
  async eval(expr) {
    const res = await this.send('Runtime.evaluate', {
      expression: expr,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      throw new Error(`Eval error: ${res.exceptionDetails.text} ${res.exceptionDetails.exception?.description || ''}`);
    }
    return res.result?.value;
  }
  async screenshot(filePath, fullPage = false) {
    const res = await this.send('Page.captureScreenshot', {
      format: 'png',
      captureBeyondViewport: fullPage,
    });
    fs.writeFileSync(filePath, Buffer.from(res.data, 'base64'));
  }
  close() {
    try { this.ws.close(); } catch { /* noop */ }
  }
}

async function apiFetch(baseUrl, cookie, originHeader, route, init = {}) {
  const method = (init.method || 'GET').toUpperCase();
  const headers = {
    cookie,
    ...(init.headers || {}),
  };
  if (method !== 'GET' && method !== 'HEAD') {
    headers.origin = originHeader;
  }
  const res = await fetch(`${baseUrl}${route}`, { ...init, headers });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* bukan JSON */ }
  if (!res.ok) {
    throw new Error(`${method} ${route} gagal (${res.status}): ${json?.error || text.slice(0, 200)}`);
  }
  return json;
}

async function clickByText(cdp, selector, textPrefix) {
  const ok = await cdp.eval(`(() => {
    const target = ${JSON.stringify(textPrefix)};
    const els = Array.from(document.querySelectorAll(${JSON.stringify(selector)}));
    const el = els.find((node) => {
      const r = node.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) return false;
      const cs = getComputedStyle(node);
      if (cs.visibility === 'hidden' || cs.display === 'none') return false;
      return (node.innerText || node.textContent || '').trim().startsWith(target);
    });
    if (!el) return false;
    el.click();
    return true;
  })()`);
  if (!ok) {
    throw new Error(`Elemen tidak ditemukan atau tersembunyi: ${selector} ("${textPrefix}")`);
  }
}

async function clickRequired(cdp, selector) {
  const ok = await cdp.eval(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return false;
    el.click();
    return true;
  })()`);
  if (!ok) {
    throw new Error(`Selector tidak ditemukan: ${selector}`);
  }
}

const AUDIT_SCRIPT = `(() => {
  const canvas = document.createElement('canvas');
  canvas.width = 1;
  canvas.height = 1;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const colorCache = new Map();

  function parseColor(str) {
    if (!str || !ctx) return null;
    if (colorCache.has(str)) return colorCache.get(str);
    if (str === 'transparent') {
      const val = { r: 0, g: 0, b: 0, a: 0 };
      colorCache.set(str, val);
      return val;
    }
    ctx.clearRect(0, 0, 1, 1);
    ctx.fillStyle = 'rgba(0, 0, 0, 0)';
    ctx.fillStyle = str;
    ctx.fillRect(0, 0, 1, 1);
    const d = ctx.getImageData(0, 0, 1, 1).data;
    const val = { r: d[0], g: d[1], b: d[2], a: Number((d[3] / 255).toFixed(4)) };
    colorCache.set(str, val);
    return val;
  }

  function composite(fg, bg) {
    const a = fg.a + bg.a * (1 - fg.a);
    if (a <= 0) return { r: 255, g: 255, b: 255, a: 1 };
    return {
      r: Math.round((fg.r * fg.a + bg.r * bg.a * (1 - fg.a)) / a),
      g: Math.round((fg.g * fg.a + bg.g * bg.a * (1 - fg.a)) / a),
      b: Math.round((fg.b * fg.a + bg.b * bg.a * (1 - fg.a)) / a),
      a,
    };
  }

  function effectiveBg(el) {
    const layers = [];
    let cur = el;
    while (cur) {
      const c = parseColor(getComputedStyle(cur).backgroundColor);
      if (c && c.a > 0) {
        layers.push(c);
        if (c.a >= 0.999) break;
      }
      cur = cur.parentElement;
    }
    let acc = { r: 255, g: 255, b: 255, a: 1 };
    for (let i = layers.length - 1; i >= 0; i--) {
      acc = composite(layers[i], acc);
    }
    return acc;
  }

  function luminance({ r, g, b }) {
    const s = [r, g, b].map((v) => {
      const x = v / 255;
      return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * s[0] + 0.7152 * s[1] + 0.0722 * s[2];
  }

  function contrastRatio(c1, c2) {
    const l1 = luminance(c1);
    const l2 = luminance(c2);
    return Number(((Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)).toFixed(2));
  }

  const sw = document.documentElement.scrollWidth;
  const iw = window.innerWidth;
  const bodySw = document.body.scrollWidth;

  const imgs = Array.from(document.querySelectorAll('img')).filter((img) => {
    const r = img.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  });
  const brokenImages = imgs
    .filter((img) => !img.complete || img.naturalWidth === 0)
    .map((img) => img.src);

  const lowContrast = [];
  const sampleSelectors = 'h1, h2, h3, button, a, label, th, td, p, span, [data-slot="badge"], [data-slot="card-title"], [role="alert"]';
  const els = Array.from(document.querySelectorAll(sampleSelectors));
  for (const el of els) {
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) continue;
    if (el.closest('[hidden]')) continue;
    if (el.matches(':disabled') || el.closest(':disabled') || el.closest('[aria-disabled="true"]')) continue;
    const cs = getComputedStyle(el);
    if (cs.visibility === 'hidden' || cs.display === 'none' || Number(cs.opacity) < 0.2) continue;
    const text = (el.innerText || '').trim();
    if (!text) continue;
    const rawFg = parseColor(cs.color);
    const bg = effectiveBg(el);
    if (!rawFg || !bg) continue;
    const fg = rawFg.a < 1 ? composite(rawFg, bg) : rawFg;
    const ratio = contrastRatio(fg, bg);
    const fontSize = parseFloat(cs.fontSize) || 14;
    const bold = Number(cs.fontWeight) >= 700;
    const threshold = (fontSize >= 24 || (bold && fontSize >= 18.66)) ? 3.0 : 4.5;
    if (ratio < threshold) {
      lowContrast.push({
        selector: typeof el.className === 'string' && el.className ? el.className.slice(0, 60) : el.tagName,
        text: text.slice(0, 35),
        ratio,
        threshold,
        fg: cs.color,
        bg: 'rgb(' + bg.r + ', ' + bg.g + ', ' + bg.b + ')',
      });
    }
  }

  const calWrap =
    document.querySelector('[aria-label^="Pindahkan "]')?.closest('.overflow-x-auto') ||
    document.querySelector('main .overflow-x-auto');
  const calTop = calWrap && !calWrap.closest('[hidden]')
    ? Math.round(calWrap.getBoundingClientRect().top)
    : null;

  return {
    theme: document.documentElement.classList.contains('dark') ? 'dark' : 'light',
    innerWidth: iw,
    innerHeight: window.innerHeight,
    scrollWidth: sw,
    bodyScrollWidth: bodySw,
    horizontalOverflow: sw > iw + 1 || bodySw > iw + 1,
    brokenImagesCount: brokenImages.length,
    brokenImages,
    lowContrastCount: lowContrast.length,
    lowContrast: lowContrast.slice(0, 12),
    calendarTopPx: calTop,
    assistantPresent: Boolean(document.querySelector('[data-audit="assistant-board"]')),
    visibleH1: document.querySelector('h1')?.textContent?.trim() || '',
  };
})()`;

async function main() {
  if (!fs.existsSync(CHROME_BIN)) {
    throw new Error(`Google Chrome not found at ${CHROME_BIN}`);
  }
  fs.mkdirSync(OUT_DIR, { recursive: true });

  const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), 'sosmedhub-audit-data-'));
  const tmpChrome = fs.mkdtempSync(path.join(os.tmpdir(), 'sosmedhub-audit-chrome-'));
  let productEdits = 0;
  let productFixture;
  const app = createApp({
    dataDir: tmpData,
    port: 0,
    livePublishEnabled: false,
    importBaseDir: '/Users/mymac/Desktop/Instagram',
    googleFetch: fakeGoogle(),
    env: {
      GOOGLE_CLIENT_ID: 'audit-client-id',
      GOOGLE_CLIENT_SECRET: 'audit-client-secret',
      LIVE_PUBLISH_ENABLED: 'false',
      AI_API_KEY: 'audit-text-key',
      AI_BASE_URL: 'https://api.openai.com/v1',
      IMAGE_AI_API_KEY: 'audit-image-key',
      IMAGE_AI_BASE_URL: 'https://audit-images.example/v1',
      IMAGE_AI_EDITS: 'true',
    },
    fetchImpl: async (url, options) => {
      if (url.endsWith('/responses')) {
        return Response.json({ output: [
          { type: 'web_search_call', status: 'completed',
            action: { sources: [{ title: 'Sumber audit', url: 'https://example.org/kopi' }] } },
          { type: 'message', content: [{ type: 'output_text', text: JSON.stringify({
            reply: 'Riset untuk menyusun pengenalan produk laptop.',
            carousel: {
              title: 'Pengenalan laptop', caption: 'Kenali bentuk dan detail laptop.',
              slides: [
                { headline: 'Desain ringkas', body: 'Lihat proporsi layar dan bodinya.', visual: 'Laptop dari depan' },
                { headline: 'Detail dari dekat', body: 'Periksa bentuk sasis dan tepi layar.', visual: 'Laptop di studio netral' },
              ],
            },
          }) }] },
        ] });
      }
      if (url === 'https://audit-images.example/v1/images/edits') {
        const input = options.body.get('image[]');
        if (!input || !Buffer.from(await input.arrayBuffer()).equals(productFixture) ||
            !options.body.get('prompt').includes('authoritative product photo')) {
          throw new Error('Referensi produk audit tidak diteruskan sebagai input edit.');
        }
        productEdits++;
        return Response.json({ data: [{ b64_json: productFixture.toString('base64') }] });
      }
      if (url === 'https://audit-images.example/v1/images/generations') {
        return Response.json({ data: [{ b64_json: makeSolidPng(320, 320, [49, 76, 97]).toString('base64') }] });
      }
      throw new Error('Request eksternal tak terduga pada audit');
    },
  });

  let attachSessionCookie = false;
  let sessionCookie = '';
  let baseUrl = '';
  let port = 0;

  const proxyServer = http.createServer((req, res) => {
    const reqUrl = String(req.url || '');
    if (attachSessionCookie && sessionCookie && !reqUrl.startsWith('/auth/')) {
      const existing = req.headers.cookie || '';
      if (!existing.includes('__Host-sh-session=')) {
        req.headers.cookie = existing ? `${existing}; ${sessionCookie}` : sessionCookie;
      }
    }
    if (req.headers.origin === baseUrl) {
      req.headers.origin = allowedOrigin;
    }
    app.app(req, res);
  });

  await new Promise((resolve) => proxyServer.listen(0, 'localhost', resolve));
  port = proxyServer.address().port;
  baseUrl = `http://localhost:${port}`;

  let chromeProc = null;
  let cdp = null;

  const consoleErrors = [];
  const pageExceptions = [];
  const failedRequests = [];
  const report = {
    baseUrl,
    allowedOrigin,
    chrome: CHROME_BIN,
    cdpCookieSet: false,
    views: {},
    consoleErrors,
    pageExceptions,
    failedRequests,
  };

  try {
    sessionCookie = await session(baseUrl);
    attachSessionCookie = true;

    chromeProc = spawn(
      CHROME_BIN,
      [
        '--headless=new',
        '--no-sandbox',
        '--disable-gpu',
        '--disable-dev-shm-usage',
        '--disable-extensions',
        '--remote-debugging-port=0',
        `--user-data-dir=${tmpChrome}`,
        'about:blank',
      ],
      { stdio: ['ignore', 'ignore', 'pipe'] }
    );

    const dbgPort = await waitForDevToolsPort(tmpChrome);
    const targetsRes = await fetch(`http://localhost:${dbgPort}/json/list`);
    const targets = await targetsRes.json();
    const pageTarget = targets.find((t) => t.type === 'page') || targets[0];
    cdp = new CdpClient(pageTarget.webSocketDebuggerUrl);
    await cdp.connect();

    cdp.on('Runtime.consoleAPICalled', (p) => {
      if (p.type === 'error') {
        consoleErrors.push(p.args.map((a) => a.value ?? a.description ?? '').join(' '));
      }
    });
    cdp.on('Runtime.exceptionThrown', (p) => {
      pageExceptions.push(p.exceptionDetails?.text || 'uncaught exception');
    });
    cdp.on('Network.responseReceived', (p) => {
      if (p.response.status >= 400 && !p.response.url.includes('favicon')) {
        failedRequests.push({ status: p.response.status, url: p.response.url });
      }
    });

    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Network.enable');

    const [cookieName, ...cookieRest] = sessionCookie.split('=');
    const cookieValue = cookieRest.join('=');
    const cookieRes = await cdp.send('Network.setCookie', {
      name: cookieName,
      value: cookieValue,
      url: baseUrl.replace(/^http:/, 'https:'),
      path: '/',
      secure: true,
      httpOnly: true,
      sameSite: 'Lax',
    }).catch(() => ({ success: false }));
    report.cdpCookieSet = Boolean(cookieRes?.success);

    let activeTargetWidth = 1440;
    const setViewport = async (width, height, mobile = false) => {
      activeTargetWidth = width;
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width,
        height,
        deviceScaleFactor: mobile ? 2 : 1,
        mobile,
      });
    };

    const setTheme = async (theme) => {
      await cdp.eval(`(() => {
        localStorage.setItem('theme', ${JSON.stringify(theme)});
        const root = document.documentElement;
        root.classList.remove('light', 'dark');
        root.classList.add(${JSON.stringify(theme)});
      })()`);
      await sleep(150);
    };

    const capture = async (name, file, fullPage = false) => {
      await sleep(300);
      const metrics = await cdp.eval(AUDIT_SCRIPT);
      metrics.targetWidth = activeTargetWidth;
      metrics.horizontalOverflow =
        metrics.horizontalOverflow ||
        metrics.scrollWidth > activeTargetWidth + 1 ||
        metrics.innerWidth > activeTargetWidth + 1;
      await cdp.screenshot(path.join(OUT_DIR, file), fullPage);
      report.views[name] = { file, ...metrics };
      const flag = metrics.horizontalOverflow || metrics.brokenImagesCount || metrics.lowContrastCount ? 'WARN' : 'OK';
      console.log(
        `[${flag}] ${name} -> ${file} | h1="${metrics.visibleH1}" theme=${metrics.theme} overflow=${metrics.horizontalOverflow} (${metrics.scrollWidth}/${metrics.innerWidth}, target=${activeTargetWidth}) brokenImg=${metrics.brokenImagesCount} lowContrast=${metrics.lowContrastCount}`
      );
    };

    const clickNav = (label) => clickByText(cdp, 'nav[aria-label="Navigasi utama"] button', label);
    const clickHeaderButton = (label) => clickByText(cdp, 'main header button', label);

    // 1. Desktop 1440x900 — Calendar empty (light theme explicit)
    await setViewport(1440, 900, false);
    await cdp.send('Page.navigate', { url: baseUrl });
    await sleep(900);
    await setTheme('light');
    await capture('calendar-empty-desktop', '01-calendar-empty-desktop.png');

    // 2. Load demo drafts via authenticated API
    await apiFetch(baseUrl, sessionCookie, allowedOrigin, '/api/demo/load', { method: 'POST' });
    await cdp.send('Page.reload', { ignoreCache: true });
    await sleep(800);
    await setTheme('light');
    await capture('calendar-demo-desktop', '02-calendar-demo-desktop.png');

    // Upload a real PNG thumbnail via API & attach to first post so Media/Queue/Preview show real media
    const pngBuf = makeSolidPng(320, 200, [24, 22, 19]);
    const uploadRes = await apiFetch(baseUrl, sessionCookie, allowedOrigin, '/api/media/upload', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ dataBase64: pngBuf.toString('base64'), originalName: 'sampul-edutech.png' }),
    });
    const uploadedMedia = uploadRes.media;
    const postsRes = await apiFetch(baseUrl, sessionCookie, allowedOrigin, '/api/posts');
    const firstPost = postsRes.posts[0];
    if (firstPost && uploadedMedia) {
      await apiFetch(baseUrl, sessionCookie, allowedOrigin, `/api/posts/${encodeURIComponent(firstPost.id)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mediaIds: [uploadedMedia.id] }),
      });
      const draftTgt = firstPost.targets[0];
      if (draftTgt) {
        await apiFetch(baseUrl, sessionCookie, allowedOrigin, `/api/targets/${encodeURIComponent(draftTgt.id)}/publish-now`, {
          method: 'POST',
        });
        await apiFetch(baseUrl, sessionCookie, allowedOrigin, `/api/targets/${encodeURIComponent(draftTgt.id)}/metrics`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ views: 1240, likes: 68, comments: 14, saves: 22, shares: 9 }),
        });
      }
    }

    // Seed sample template, short link & default first comment for visual audit
    const chList = await apiFetch(baseUrl, sessionCookie, allowedOrigin, '/api/channels');
    const firstCh = chList.channels?.[0];
    if (firstCh) {
      await apiFetch(baseUrl, sessionCookie, allowedOrigin, `/api/channels/${encodeURIComponent(firstCh.id)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ defaultFirstComment: 'Cek panduan lengkap & short link di /r/panduan-edutech' }),
      });
    }
    await apiFetch(baseUrl, sessionCookie, allowedOrigin, '/api/templates', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        kind: 'hook',
        name: 'Hook 3 Detik Edutech',
        niche: 'Edukasi Teknologi',
        platform: 'instagram',
        content: 'Ternyata banyak yang masih salah paham soal cara kerja sensor ini:',
        tags: ['reels', 'edutech'],
      }),
    });
    await apiFetch(baseUrl, sessionCookie, allowedOrigin, '/api/templates', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        kind: 'cta',
        name: 'CTA Simpan & Diskusi',
        niche: 'Tips Praktis',
        platform: 'all',
        content: 'Simpan dulu biar tidak hilang, dan tulis pertanyaanmu di komentar.',
        tags: ['save', 'cta'],
      }),
    });
    await apiFetch(baseUrl, sessionCookie, allowedOrigin, '/api/links', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        label: 'Panduan Edutech 2027',
        slug: 'panduan-edutech',
        niche: 'Edukasi Teknologi',
        targetUrl: 'https://example.com/panduan',
        utmSource: 'instagram',
        utmMedium: 'social',
        utmCampaign: 'edutech_2027',
        utmContent: 'komentar_pertama',
      }),
    });

    await cdp.send('Page.reload', { ignoreCache: true });
    await sleep(800);

    // 3. Calendar dark mode (Tailwind v4 .dark class)
    await setTheme('dark');
    await sleep(200);
    await capture('calendar-dark-desktop', '03-calendar-dark-desktop.png');
    await setTheme('light');
    await sleep(200);

    // 4. Queue view
    await clickNav('Antrean & Draft');
    await sleep(500);
    await capture('queue-desktop', '04-queue-desktop.png');

    // 5. Media view
    await clickNav('Pustaka Media');
    await sleep(500);
    await capture('media-desktop', '05-media-desktop.png');

    // 6. Accounts / Channels view
    await clickNav('Akun & Integrasi');
    await sleep(500);
    await capture('channels-desktop', '06-channels-desktop.png');

    // 7. Analytics view
    await clickNav('Aktivitas & Metrik');
    await sleep(500);
    await capture('analytics-desktop', '07-analytics-desktop.png');

    // 8. Composer dialog (editing first scheduled event)
    await clickNav('Kalender');
    await sleep(400);
    await clickRequired(cdp, 'button[aria-label^="Pindahkan "]');
    await sleep(500);
    await capture('composer-modal-desktop', '08-composer-modal-desktop.png');
    await clickRequired(cdp, '[data-slot="dialog-close"]');
    await sleep(250);

    // 9. Importer view (full view in React UI)
    await clickHeaderButton('Impor Siap Upload');
    await sleep(900);
    await capture('importer-modal-desktop', '09-importer-modal-desktop.png');

    // 10. Auto-Reply & DM view (desktop)
    await clickNav('Auto-Reply & DM');
    await sleep(500);
    await capture('automations-desktop', '14-automations-desktop.png');

    // 11. Template & Link view (desktop: Templates + UTM Short Links tabs)
    await clickNav('Template & Link');
    await sleep(500);
    await capture('templates-desktop', '15-templates-desktop.png');
    await clickByText(cdp, '[role="tab"]', 'UTM & Short Link');
    await sleep(400);
    await capture('links-desktop', '16-links-desktop.png');

    // 12. AI Assistant view (desktop)
    await clickNav('Asisten AI');
    await sleep(500);
    await capture('assistant-desktop', '13-assistant-desktop.png');

    await clickNav('Carousel AI');
    const waitFor = async (expression) => {
      for (let i = 0; i < 80; i++) {
        if (await cdp.eval(expression)) return;
        await sleep(150);
      }
      throw new Error('Carousel audit timeout: ' + expression);
    };
    const carousel = 'section[aria-label="Studio Carousel AI"]';
    const enabled = text => `[...document.querySelectorAll('${carousel} button')].some(button => button.textContent.trim() === ${JSON.stringify(text)} && !button.disabled)`;
    await waitFor(`document.querySelector('${carousel} select')?.options.length > 1`);
    await cdp.eval(`(() => {
      const root = document.querySelector('${carousel}');
      const select = root.querySelector('select');
      select.selectedIndex = 1;
      select.dispatchEvent(new Event('change', { bubbles: true }));
      const count = root.querySelector('input[type="number"]');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(count, '2');
      count.dispatchEvent(new Event('input', { bubbles: true }));
      const brief = root.querySelector('textarea');
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(brief, 'Detail produk laptop');
      brief.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await waitFor(enabled('Riset dan susun naskah'));
    await clickByText(cdp, carousel + ' button', 'Riset dan susun naskah');
    const productSelector = carousel + ' fieldset';
    await waitFor(`document.querySelectorAll('${productSelector}').length === 2`);
    await cdp.eval(`(() => {
      const select = document.querySelector('${carousel} select:has(option[value="preset-modern-tech"])');
      select.value = 'preset-modern-tech';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await clickByText(cdp, carousel + ' button', 'Salin ke profil kustom');
    await waitFor(`[...document.querySelectorAll('${carousel} option')].some(option => option.textContent.includes('Modern Tech kustom'))`);

    // Synthetic laptop fixture used solely for exercising the upload and crop UI.
    const encodedPhoto = await cdp.eval(`(() => {
      const canvas = document.createElement('canvas');
      canvas.width = 960; canvas.height = 600;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#dce0e7'; ctx.fillRect(0, 0, 960, 600);
      ctx.fillStyle = '#313640'; ctx.beginPath(); ctx.roundRect(247, 118, 466, 306, 16); ctx.fill();
      ctx.fillStyle = '#7d9ec0'; ctx.fillRect(267, 139, 426, 260);
      ctx.fillStyle = '#afb8c3'; ctx.beginPath(); ctx.moveTo(245, 422); ctx.lineTo(715, 422);
      ctx.lineTo(783, 464); ctx.lineTo(177, 464); ctx.closePath(); ctx.fill();
      ctx.fillStyle = '#606a77'; ctx.fillRect(177, 463, 606, 9);
      return canvas.toDataURL('image/png').split(',')[1];
    })()`);
    productFixture = Buffer.from(encodedPhoto, 'base64');
    await cdp.eval(`(() => {
      const upload = document.querySelector('${productSelector} input[type="file"]');
      const file = new File([Uint8Array.from(atob(${JSON.stringify(encodedPhoto)}), char => char.charCodeAt(0))],
        'laptop-audit.png', { type: 'image/png' });
      const transfer = new DataTransfer();
      transfer.items.add(file);
      upload.files = transfer.files;
      upload.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await waitFor(enabled('Pakai foto asli'));
    await clickByText(cdp, productSelector + ' button', 'Pakai foto asli');
    await clickByText(cdp, productSelector + ' button', 'Lepas referensi');
    await waitFor(`document.querySelector('${carousel} article img[alt^="Bingkai gambar"]') !== null`);
    if (productEdits) throw new Error('Pemakaian foto asli memanggil provider.');
    await cdp.eval(`(() => {
      const cover = [...document.querySelectorAll('${carousel} article select')].find(select => select.querySelector('option[value="cover"]'));
      cover.value = 'cover';
      cover.dispatchEvent(new Event('change', { bubbles: true }));
      const select = document.querySelectorAll('${productSelector} select')[1];
      select.value = [...select.options].find(option => option.textContent === 'laptop-audit.png').value;
      select.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await waitFor(`document.querySelectorAll('${productSelector} img').length === 1`);
    await cdp.eval(`(() => {
      const input = document.querySelector('${productSelector} textarea');
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(input, 'Pertahankan sasis, ubah latar studio.');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await waitFor(enabled('Buat gambar dari referensi'));
    await clickByText(cdp, productSelector + ' button', 'Buat gambar dari referensi');
    await waitFor(`document.querySelectorAll('${carousel} article img[alt^="Bingkai gambar"]').length === 2`);
    if (productEdits !== 1) throw new Error('Mock edit foto harus dipanggil tepat satu kali.');
    await clickRequired(cdp, carousel + ' button[aria-label="Geser slide 2 ke atas"]');
    await cdp.eval(`document.querySelector('${productSelector} img').scrollIntoView({block: 'center'})`);
    await capture('carousel-reference-editor-desktop', '23-carousel-reference-editor-desktop.png');
    await setViewport(390, 844, true);
    await capture('carousel-reference-editor-mobile', '24-carousel-reference-editor-mobile.png');
    await setViewport(1440, 900, false);
    await waitFor(enabled('Render pratinjau'));
    await clickByText(cdp, carousel + ' button', 'Render pratinjau');
    await waitFor(`document.querySelectorAll('${carousel} figure img').length === 2`);
    await cdp.eval(`document.querySelector('${carousel} figure').scrollIntoView()`);
    await capture('carousel-desktop', '19-carousel-desktop.png');
    await setTheme('dark');
    await capture('carousel-desktop-dark', '20-carousel-desktop-dark.png');
    await setViewport(390, 844, true);
    await capture('carousel-mobile-dark', '21-carousel-mobile-dark.png');
    await setTheme('light');
    await capture('carousel-mobile', '22-carousel-mobile.png');
    await setViewport(1440, 900, false);

    const previewHashes = await cdp.eval(`Promise.all([...document.querySelectorAll('${carousel} figure img')].map(async img => {
      const bytes = await (await fetch(img.src)).arrayBuffer();
      return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)));
    }))`, true);
    await clickRequired(cdp, carousel + ' input[type="checkbox"]');
    await waitFor(enabled('Simpan draft carousel'));
    await clickByText(cdp, carousel + ' button', 'Simpan draft carousel');
    await waitFor(enabled('Buka Antrean & Draft'));
    const carouselPost = (await apiFetch(baseUrl, sessionCookie, allowedOrigin, '/api/posts')).posts
      .find(post => post.sourceRef.startsWith('carousel-ai:'));
    if (carouselPost?.targets[0]?.postFormat !== 'carousel' || carouselPost.targets[0].status !== 'draft' ||
        carouselPost.media.length !== 2) throw new Error('Draft carousel hasil audit tidak valid.');

    const savedHashes = await cdp.eval(`Promise.all(${JSON.stringify(carouselPost.media.map(item => item.url))}.map(async url => {
      const bytes = await (await fetch(url)).arrayBuffer();
      return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)));
    }))`, true);
    if (JSON.stringify(previewHashes) !== JSON.stringify(savedHashes)) {
      throw new Error('PNG draft berbeda dari PNG pratinjau atau urutan slide berubah.');
    }

    // 13. Mobile 390x844 — Templates & Links
    await clickNav('Template & Link');
    await sleep(400);
    await setViewport(390, 844, true);
    await sleep(500);
    await capture('templates-mobile', '17-templates-mobile.png');
    await clickByText(cdp, '[role="tab"]', 'UTM & Short Link');
    await sleep(400);
    await capture('links-mobile', '18-links-mobile.png');
    await setViewport(1440, 900, false);
    await sleep(250);

    // 14. Mobile 390x844 — Calendar
    await clickNav('Kalender');
    await sleep(400);
    await setViewport(390, 844, true);
    await sleep(500);
    await capture('calendar-mobile', '10-calendar-mobile.png');

    // 12. Mobile 390x844 — Composer dialog
    await clickHeaderButton('Buat Postingan');
    await sleep(500);
    await capture('composer-mobile', '12-composer-mobile.png');
    await clickRequired(cdp, '[data-slot="dialog-close"]');
    await sleep(250);

    // 13. Mobile 390x844 — Queue (sidebar tersembunyi di <lg, pindah tab di viewport desktop)
    await setViewport(1440, 900, false);
    await sleep(250);
    await clickNav('Antrean & Draft');
    await sleep(400);
    await setViewport(390, 844, true);
    await sleep(500);
    await capture('queue-mobile', '11-queue-mobile.png');

    fs.writeFileSync(path.join(OUT_DIR, 'audit-report.json'), JSON.stringify(report, null, 2));
    console.log('\nAudit summary:');
    console.log(`- CDP cookie set: ${report.cdpCookieSet} (proxy fallback active)`);
    console.log(`- Console errors: ${consoleErrors.length}`);
    console.log(`- Page exceptions: ${pageExceptions.length}`);
    console.log(`- Failed HTTP requests: ${failedRequests.length}`);
    if (consoleErrors.length) console.log('  consoleErrors:', consoleErrors);
    if (pageExceptions.length) console.log('  pageExceptions:', pageExceptions);
    if (failedRequests.length) console.log('  failedRequests:', failedRequests);
    console.log(`- Screenshots saved to: ${OUT_DIR}`);
  } finally {
    cdp?.close();
    if (chromeProc) {
      chromeProc.kill('SIGTERM');
      await new Promise((r) => chromeProc.once('exit', r)).catch(() => {});
    }
    if (proxyServer.listening) {
      await new Promise((r) => proxyServer.close(r));
    }
    await app.stop();
    fs.rmSync(tmpData, { recursive: true, force: true });
    fs.rmSync(tmpChrome, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

main().catch((err) => {
  console.error('Visual audit failed:', err);
  process.exit(1);
});
