'use strict';

const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { URL } = require('node:url');
const express = require('express');

const { createAuth } = require('./middleware/auth');
const { getConfig, utcToLocalParts, nowUtcIso } = require('../lib/config');
const { openDatabase } = require('../lib/db');
const { runDueTick } = require('../lib/scheduler');
const { syncDueMetrics } = require('../lib/insights');
const { metaConnect } = require('../lib/meta-connect');
const { handleError, sendError } = require('./http');
const registerMeta = require('./routes/meta');
const registerChannels = require('./routes/channels');
const registerPosts = require('./routes/posts');
const registerTargets = require('./routes/targets');
const registerMedia = require('./routes/media');
const registerWorkspace = require('./routes/workspace');
const registerAi = require('./routes/ai');
const registerCarousel = require('./routes/carousel');
const registerAssistant = require('./routes/assistant');
const registerTelegram = require('./routes/telegram');
const registerAutomations = require('./routes/automations');
const registerTemplates = require('./routes/templates');

function createApp(overrides = {}) {
  const config = getConfig(overrides);
  const {
    GOOGLE_CLIENT_ID,
    GOOGLE_CLIENT_SECRET,
    META_VAULT_KEY,
    META_APP_ID,
    META_APP_SECRET,
    THREADS_APP_ID,
    THREADS_APP_SECRET,
    META_CONFIG_ID,
    ...env
  } = overrides.env || process.env;
  const db = openDatabase(config);
  const meta = metaConnect(db, config, {
    META_VAULT_KEY,
    META_APP_ID,
    META_APP_SECRET,
    THREADS_APP_ID,
    THREADS_APP_SECRET,
    META_CONFIG_ID,
  }, overrides.metaFetch);
  config.meta = meta;

  const app = express();
  const router = express.Router();
  const authorize = createAuth({ GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET }, overrides.googleFetch);

  app.disable('x-powered-by');
  app.use((req, res, next) => {
    res.set({
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'same-origin',
      'X-Frame-Options': 'DENY',
    });
    next();
  });
  app.use((req, res, next) => {
    if (req.path === '/react' || req.path === '/react/') return res.redirect(308, '/');
    return next();
  });
  app.use(async (req, res, next) => {
    const url = new URL(req.originalUrl || req.url || '/', `http://${req.headers.host || 'localhost'}`);
    res.locals.url = url;
    try {
      if (await authorize(req, res, url)) next();
    } catch (error) {
      next(error);
    }
  });

  // Register Meta webhook routes before registerMeta catch-all on /api/meta/*
  registerAutomations(router, { db, config, env, meta, fetchImpl: overrides.fetchImpl });
  registerMeta(router, { meta });
  registerWorkspace(router, { db, config, env, meta });
  registerAi(router, { config, fetchImpl: overrides.fetchImpl });
  registerAssistant(router, { db, config, env, fetchImpl: overrides.fetchImpl });
  registerCarousel(router, { db, config, fetchImpl: overrides.fetchImpl });
  registerTelegram(router, { db, config, env, fetchImpl: overrides.fetchImpl });
  registerChannels(router, { db, config, env });
  registerPosts(router, { db, config, env, fetchImpl: overrides.fetchImpl });
  registerTargets(router, { db, config, env, fetchImpl: overrides.fetchImpl });
  registerMedia(router, { db, config, env });
  registerTemplates(router, { db, config });
  app.use(router);

  const reactIndex = path.join(config.publicDir, 'react', 'index.html');
  const legacyIndex = path.join(config.publicDir, 'index.html');
  const serveMainUi = (_req, res) => {
    return res.sendFile(fs.existsSync(reactIndex) ? reactIndex : legacyIndex);
  };

  app.get('/', serveMainUi);
  app.use(express.static(config.publicDir, {
    index: false,
    fallthrough: true,
    setHeaders(res) {
      res.set({
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'same-origin',
        'Cache-Control': 'private, no-store',
      });
    },
  }));
  app.use((req, res) => {
    if (req.path === '/api' || req.path.startsWith('/api/') || req.path.startsWith('/auth/meta/')) {
      return sendError(res, 404, `Endpoint tidak ditemukan: ${req.method} ${req.path}`);
    }
    return serveMainUi(req, res);
  });
  app.use(handleError);

  const server = http.createServer(app);
  let timer = null;
  let tickCount = 0;
  function startScheduler() {
    if (timer) return;
    timer = setInterval(() => {
      tickCount += 1;
      runDueTick(db, config, { env, fetchImpl: overrides.fetchImpl }).catch((error) =>
        console.error('[Scheduler Tick Error]', error)
      );
      if (tickCount % 6 === 1) {
        syncDueMetrics(db, config, { env, fetchImpl: overrides.fetchImpl }).catch((error) =>
          console.error('[Insights Sync Error]', error)
        );
      }
      if (tickCount === 1 || tickCount % 240 === 0) {
        meta.checkTokenHealthAndAlert({
          env,
          fetchImpl: overrides.fetchImpl,
          tzOffsetMinutes: config.tzOffsetMinutes,
          tzLabel: config.tzLabel,
        }).catch((error) =>
          console.error('[Meta Token Health Error]', error)
        );
      }
    }, config.schedulerIntervalMs);
    timer.unref?.();
  }

  function stop() {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
    return new Promise((resolve) => {
      if (!server.listening) {
        try { db.close(); } catch { /* noop */ }
        resolve();
        return;
      }
      server.close(() => {
        try { db.close(); } catch { /* noop */ }
        resolve();
      });
    });
  }

  return { server, app, db, config, startScheduler, stop };
}

if (require.main === module) {
  const app = createApp();
  app.server.listen(app.config.port, app.config.host, () => {
    app.startScheduler();
    console.log(
      `SosmedHub berjalan di http://localhost:${app.config.port} | TZ: ${app.config.tzLabel} | Mode: ${app.config.livePublishEnabled ? 'LIVE GUARD AKTIF' : 'SAFE DRY-RUN'}`
    );
  });
  const shutdown = () => {
    app.stop().then(() => process.exit(0));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

module.exports = { createApp };
