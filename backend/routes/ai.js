'use strict';

const { sendJson, sendError, jsonBody } = require('../http');
const { createAiProvider, AiProviderError } = require('../ai');

module.exports = function register(router, { config, fetchImpl }) {
  const provider = createAiProvider(config, fetchImpl);

  router.post('/api/ai/generate', jsonBody, async (req, res) => {
    try {
      const result = await provider.generateContent(req.body ?? {});
      return sendJson(res, 200, result);
    } catch (error) {
      if (error instanceof AiProviderError) return sendError(res, error.statusCode, error.message);
      throw error;
    }
  });
};
