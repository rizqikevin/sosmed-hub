'use strict';

const express = require('express');

function sendJson(res, status, data) {
  return res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' }).status(status).json(data);
}

function sendError(res, status, message, details) {
  return sendJson(res, status, details ? { error: message, details } : { error: message });
}

function jsonParser(limit) {
  // Existing JSON endpoints accept clients that omit Content-Type. Mount only on JSON routes.
  return express.json({ limit, type: () => true, inflate: false });
}

function handleError(err, req, res, next) {
  if (res.headersSent) return next(err);
  const status = err.statusCode || err.status || 500;
  if (status >= 500) {
    console.error('[SosmedHub Error]', err.message);
    return sendError(res, 500, 'Terjadi kesalahan server.');
  }
  if (err.type === 'entity.parse.failed') return sendError(res, 400, 'JSON body tidak valid.');
  if (err.type === 'entity.too.large') return sendError(res, 413, 'Ukuran request melebihi batas.');
  return sendError(res, status, err.message);
}

module.exports = { sendJson, sendError, jsonParser, jsonBody: jsonParser('2mb'), handleError };
