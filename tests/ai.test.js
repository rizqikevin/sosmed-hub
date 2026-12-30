'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createAiProvider, AiProviderError, parseGeneratedContent } = require('../backend/ai');

function providerWith(response, config = {}) {
  return createAiProvider(
    { ai: { baseUrl: 'https://9router.example/v1', apiKey: 'secret', model: 'test-model', ...config } },
    async (url, options) => {
      assert.equal(url, 'https://9router.example/v1/chat/completions');
      assert.equal(options.headers.Authorization, 'Bearer secret');
      return response;
    },
  );
}

test('AI provider parses fenced JSON and normalizes hashtags', () => {
  const result = parseGeneratedContent('```json\n{"title":"Judul","caption":"Isi","firstComment":"Komentar","hashtags":["#Sosmed","teknologi"]}\n```');
  assert.deepEqual(result, {
    title: 'Judul',
    caption: 'Isi',
    firstComment: 'Komentar',
    hashtags: ['#Sosmed', 'teknologi'],
  });
});

test('AI provider sends OpenAI-compatible chat completion request', async () => {
  const provider = providerWith({
    ok: true,
    async json() {
      return { choices: [{ message: { content: '{"title":"AI","caption":"Caption","firstComment":"Komentar","hashtags":["ai"]}' } }] };
    },
  });
  const result = await provider.generateContent({ topic: 'Edukasi baterai laptop', platform: 'Instagram' });
  assert.equal(result.title, 'AI');
  assert.equal(result.caption, 'Caption');
});

test('AI provider fails closed when credentials are missing', async () => {
  const provider = createAiProvider({ ai: { baseUrl: 'https://api.openai.com/v1', apiKey: '', model: '' } });
  await assert.rejects(
    () => provider.generateContent({ topic: 'Topik valid' }),
    (error) => error instanceof AiProviderError && error.statusCode === 503
      && error.message.includes('AI_API_KEY, AI_MODEL') && !error.message.includes('AI_BASE_URL'),
  );
});
