'use strict';

const crypto = require('node:crypto');
const { jsonParser, sendError, sendJson } = require('../http');

function sessionKey(req) {
  return crypto
    .createHash('sha256')
    .update(
      req.headers.cookie?.match(/(?:^|;\s*)__Host-sh-session=([^;]+)/)?.[1] || ''
    )
    .digest('hex');
}

module.exports = function registerMeta(router, { meta }) {
  const metaPaths = /^\/(?:api|auth)\/meta\//;
  const parseBody = jsonParser(16384);
  const notFound = (req, res) => sendError(res, 404, 'Rute tidak tersedia.');
  const back = (res, msg) => res.redirect(303, '/?meta=' + msg);

  router.all(metaPaths, (req, res, next) => {
    meta.prunePending();
    next();
  });
  // Express otherwise runs GET handlers for HEAD, even for OAuth callbacks.
  router.head(metaPaths, notFound);

  router.get(/^\/auth\/meta\/(facebook|threads)\/start$/, (req, res) => {
    const result = meta.beginAuth(req.params[0], sessionKey(req));
    if (!result.ok) return back(res, result.reason);
    return res.redirect(303, result.url);
  });

  router.get(/^\/auth\/meta\/(facebook|threads)\/callback$/, async (req, res) => {
    const searchParams =
      res.locals.url?.searchParams ||
      new URL(req.originalUrl, meta.origin).searchParams;
    const result = await meta.finishAuth(
      req.params[0],
      sessionKey(req),
      searchParams.get('state'),
      searchParams.get('code')
    );
    return back(res, result.ok ? result.status : result.reason);
  });

  router.get(/^\/api\/meta\/accounts$/, (req, res) => {
    return sendJson(res, 200, {
      accounts: meta.listPendingAccounts(sessionKey(req)),
    });
  });

  router.post(/^\/api\/meta\/app$/, parseBody, (req, res) => {
    const data = req.body ?? {};
    const result = meta.saveApp(data.provider, data.id, data.secret);
    if (!result.ok) return sendError(res, 400, result.error);
    return sendJson(res, 200, { ok: true });
  });

  router.post(/^\/api\/meta\/connect$/, parseBody, (req, res) => {
    const data = req.body ?? {};
    const result = meta.connectPendingAccount(
      sessionKey(req),
      data.platform,
      data.id
    );
    if (!result.ok) return sendError(res, 400, result.error);
    return sendJson(res, 200, { channelId: result.channelId });
  });

  router.post(/^\/api\/meta\/disconnect$/, parseBody, (req, res) => {
    const data = req.body ?? {};
    const result = meta.disconnectChannel(data.channelId);
    if (!result.ok) return sendError(res, 400, result.error);
    return sendJson(res, 200, { ok: true });
  });

  router.get(/^\/api\/meta\/health$/, async (req, res) => {
    const searchParams =
      res.locals.url?.searchParams ||
      new URL(req.originalUrl, meta.origin).searchParams;
    const verifyRemote =
      searchParams.get('verify') === '1' ||
      searchParams.get('verify') === 'true';
    const report = await meta.inspectTokenHealth({
      verifyRemote,
      autoRefreshThreads: false,
    });
    return sendJson(res, 200, report);
  });

  router.post(metaPaths, parseBody, (req, res) =>
    sendError(res, 400, 'Permintaan tidak tersedia.')
  );
  router.all(metaPaths, notFound);
};