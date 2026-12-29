'use strict';

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { createApp } = await import('../backend/app.js');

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
  ihdr[8] = 8; ihdr[9] = 2; // 8-bit RGB
  const row = Buffer.alloc(1 + width * 3);
  row[0] = 0;
  for (let x = 0; x < width; x++) {
    const stripe = (x > width * 0.68 && x < width * 0.78);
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

const AUDIT_SCRIPT = `(() => {
  function parseColor(str) {
    if (!str) return null;
    const m = str.match(/rgba?\\((\\d+),\\s*(\\d+),\\s*(\\d+)(?:,\\s*([\\d.]+))?\\)/);
    if (!m) return null;
    return { r: +m[1], g: +m[2], b: +m[3], a: m[4] === undefined ? 1 : +m[4] };
  }
  function effectiveBg(el) {
    let cur = el;
    while (cur && cur !== document.documentElement) {
      const c = parseColor(getComputedStyle(cur).backgroundColor);
      if (c && c.a > 0.85) return c;
      cur = cur.parentElement;
    }
    return parseColor(getComputedStyle(document.body).backgroundColor) || { r: 255, g: 255, b: 255, a: 1 };
  }
  function luminance({ r, g, b }) {
    const s = [r, g, b].map((v) => {
      const x = v / 255;
      return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * s[0] + 0.7152 * s[1] + 0.0722 * s[2];
  }
  function contrastRatio(c1, c2) {
    const l1 = luminance(c1), l2 = luminance(c2);
    return Number(((Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)).toFixed(2));
  }

  const sw = document.documentElement.scrollWidth;
  const iw = window.innerWidth;
  const bodySw = document.body.scrollWidth;

  const imgs = Array.from(document.querySelectorAll('img')).filter((img) => {
    const r = img.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  });
  const brokenImages = imgs.filter((img) => !img.complete || img.naturalWidth === 0).map((img) => img.src);

  const lowContrast = [];
  const sampleSelectors = 'h1, h2, h3, .nav-item, .btn, .status-pill, .cal-event-title, .cal-day-num, .brand-name, .brand-sub, .page-subtitle, .kpi-label, .kpi-val, .field-label, .channel-mini-name';
  const els = Array.from(document.querySelectorAll(sampleSelectors));
  for (const el of els) {
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) continue;
    if (el.closest('[hidden]')) continue;
    const cs = getComputedStyle(el);
    if (cs.visibility === 'hidden' || Number(cs.opacity) < 0.2) continue;
    const text = (el.innerText || '').trim();
    if (!text) continue;
    const fg = parseColor(cs.color);
    const bg = effectiveBg(el);
    if (!fg || !bg) continue;
    const ratio = contrastRatio(fg, bg);
    const fontSize = parseFloat(cs.fontSize) || 14;
    const bold = Number(cs.fontWeight) >= 700;
    const threshold = (fontSize >= 24 || (bold && fontSize >= 18.66)) ? 3.0 : 4.5;
    if (ratio < threshold) {
      lowContrast.push({
        selector: el.className || el.tagName,
        text: text.slice(0, 35),
        ratio,
        threshold,
        fg: cs.color,
        bg: \`rgb(\${bg.r}, \${bg.g}, \${bg.b})\`,
      });
    }
  }

  const calWrap = document.querySelector('.calendar-wrap');
  const calTop = calWrap && !calWrap.closest('[hidden]') ? Math.round(calWrap.getBoundingClientRect().top) : null;

  return {
    theme: document.documentElement.getAttribute('data-theme') || 'light',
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
  const app = createApp({
    dataDir: tmpData,
    port: 0,
    livePublishEnabled: false,
    importBaseDir: '/Users/mymac/Desktop/Instagram',
  });

  await new Promise((resolve) => app.server.listen(0, 'localhost', resolve));
  const port = app.server.address().port;
  const baseUrl = `http://localhost:${port}`;
  let chromeProc = null;
  let cdp = null;

  const consoleErrors = [];
  const pageExceptions = [];
  const failedRequests = [];
  const report = { baseUrl, chrome: CHROME_BIN, views: {}, consoleErrors, pageExceptions, failedRequests };

  try {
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

    const setViewport = async (width, height, mobile = false) => {
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width,
        height,
        deviceScaleFactor: mobile ? 2 : 1,
        mobile,
      });
    };

    const capture = async (name, file, fullPage = false) => {
      await sleep(300);
      const metrics = await cdp.eval(AUDIT_SCRIPT);
      await cdp.screenshot(path.join(OUT_DIR, file), fullPage);
      report.views[name] = { file, ...metrics };
      const flag = metrics.horizontalOverflow || metrics.brokenImagesCount || metrics.lowContrastCount ? 'WARN' : 'OK';
      console.log(
        `[${flag}] ${name} -> ${file} | overflow=${metrics.horizontalOverflow} (${metrics.scrollWidth}/${metrics.innerWidth}) brokenImg=${metrics.brokenImagesCount} lowContrast=${metrics.lowContrastCount}`
      );
    };

    // 1. Desktop 1440x900 — Calendar empty
    await setViewport(1440, 900, false);
    await cdp.send('Page.navigate', { url: baseUrl });
    await sleep(900);
    await capture('calendar-empty-desktop', '01-calendar-empty-desktop.png');

    // 2. Load demo drafts via UI button
    await cdp.eval(`document.querySelector('#btn-load-demo')?.click()`);
    await sleep(700);
    await capture('calendar-demo-desktop', '02-calendar-demo-desktop.png');

    // Upload a real PNG thumbnail via API & attach to first post so Media/Queue/Preview show real media
    const pngBuf = makeSolidPng(320, 200, [24, 22, 19]);
    const upRes = await fetch(`${baseUrl}/api/media/upload`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ dataBase64: pngBuf.toString('base64'), originalName: 'sampul-edutech.png' }),
    });
    const uploadedMedia = (await upRes.json()).media;
    const postsRes = await (await fetch(`${baseUrl}/api/posts`)).json();
    const firstPost = postsRes.posts[0];
    if (firstPost && uploadedMedia) {
      await fetch(`${baseUrl}/api/posts/${firstPost.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mediaIds: [uploadedMedia.id] }),
      });
      const draftTgt = firstPost.targets[0];
      if (draftTgt) {
        await fetch(`${baseUrl}/api/targets/${draftTgt.id}/publish-now`, { method: 'POST' });
        await fetch(`${baseUrl}/api/targets/${draftTgt.id}/metrics`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ views: 1240, likes: 68, comments: 14, saves: 22, shares: 9 }),
        });
      }
    }

    await cdp.send('Page.reload', { ignoreCache: true });
    await sleep(800);

    // 3. Calendar dark mode
    await cdp.eval(`document.querySelector('#btn-theme-toggle')?.click()`);
    await sleep(400);
    await capture('calendar-dark-desktop', '03-calendar-dark-desktop.png');
    await cdp.eval(`document.querySelector('#btn-theme-toggle')?.click()`);
    await sleep(300);

    // 4. Queue view
    await cdp.eval(`document.querySelector('#main-nav [data-view="queue"]')?.click()`);
    await sleep(500);
    await capture('queue-desktop', '04-queue-desktop.png');

    // 5. Media view
    await cdp.eval(`document.querySelector('#main-nav [data-view="media"]')?.click()`);
    await sleep(500);
    await capture('media-desktop', '05-media-desktop.png');

    // 6. Channels view
    await cdp.eval(`document.querySelector('#main-nav [data-view="channels"]')?.click()`);
    await sleep(500);
    await capture('channels-desktop', '06-channels-desktop.png');

    // 7. Analytics view
    await cdp.eval(`document.querySelector('#main-nav [data-view="analytics"]')?.click()`);
    await sleep(500);
    await capture('analytics-desktop', '07-analytics-desktop.png');

    // 8. Composer modal (editing post with attached PNG media & caption)
    await cdp.eval(`document.querySelector('#main-nav [data-view="calendar"]')?.click()`);
    await sleep(400);
    await cdp.eval(`document.querySelector('.cal-event')?.click()`);
    await sleep(500);
    await capture('composer-modal-desktop', '08-composer-modal-desktop.png');
    await cdp.eval(`document.querySelector('#btn-close-composer')?.click()`);
    await sleep(250);

    // 9. Importer modal (real read-only scan of /Users/mymac/Desktop/Instagram)
    await cdp.eval(`document.querySelector('#btn-open-importer')?.click()`);
    await sleep(900);
    await capture('importer-modal-desktop', '09-importer-modal-desktop.png');
    await cdp.eval(`document.querySelector('[data-close-modal="importer-modal"]')?.click()`);
    await sleep(250);

    // 10. Mobile 390x844 — Calendar
    await setViewport(390, 844, true);
    await sleep(500);
    await capture('calendar-mobile', '10-calendar-mobile.png');

    // 11. Mobile 390x844 — Queue
    await cdp.eval(`document.querySelector('#main-nav [data-view="queue"]')?.click()`);
    await sleep(500);
    await capture('queue-mobile', '11-queue-mobile.png');

    // 12. Mobile 390x844 — Composer modal
    await cdp.eval(`document.querySelector('#btn-new-post-mobile')?.click()`);
    await sleep(500);
    await capture('composer-mobile', '12-composer-mobile.png');

    fs.writeFileSync(path.join(OUT_DIR, 'audit-report.json'), JSON.stringify(report, null, 2));
    console.log('\nAudit summary:');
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
    await app.stop();
    fs.rmSync(tmpData, { recursive: true, force: true });
    fs.rmSync(tmpChrome, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('Visual audit failed:', err);
  process.exit(1);
});
