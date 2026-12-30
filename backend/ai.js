'use strict';

class AiProviderError extends Error {
  constructor(message, statusCode = 502) {
    super(message);
    this.name = 'AiProviderError';
    this.statusCode = statusCode;
  }
}

function aiSetupHint(ai) {
  const missing = [];
  if (!ai.apiKey?.trim()) missing.push('AI_API_KEY');
  if (!ai.model?.trim()) missing.push('AI_MODEL');
  if (!ai.baseUrl?.trim()) missing.push('AI_BASE_URL');
  return missing.length ? `AI belum aktif. Tulis caption secara manual, atau minta admin mengatur ${missing.join(', ')} di server.` : null;
}

function chatCompletionsUrl(baseUrl) {
  const base = String(baseUrl || '').trim().replace(/\/+$/, '');
  if (!base) throw new AiProviderError('AI endpoint belum dikonfigurasi.', 503);
  return /\/chat\/completions$/i.test(base) ? base : `${base}/chat/completions`;
}

function parseGeneratedContent(value) {
  const raw = typeof value === 'string' ? value.trim() : '';
  const cleaned = raw.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
  const candidates = [cleaned];
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start >= 0 && end > start) candidates.push(cleaned.slice(start, end + 1));

  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue;
      const hashtags = Array.isArray(parsed.hashtags)
        ? parsed.hashtags.map((tag) => String(tag).trim()).filter(Boolean).slice(0, 12)
        : [];
      return {
        title: String(parsed.title || '').trim().slice(0, 180),
        caption: String(parsed.caption || '').trim().slice(0, 10_000),
        firstComment: String(parsed.firstComment || '').trim().slice(0, 2_000),
        hashtags,
      };
    } catch {
      // Try the next bounded JSON candidate.
    }
  }
  throw new AiProviderError('Respons AI tidak berformat JSON yang valid.');
}

function createAiProvider(config, fetchImpl = fetch) {
  const ai = config.ai || {};
  const apiKey = String(ai.apiKey || '').trim();
  const model = String(ai.model || '').trim();
  const setupHint = aiSetupHint(ai);
  const timeoutMs = Math.max(5_000, Math.min(120_000, Number(ai.timeoutMs) || 45_000));

  async function generateContent({ topic, currentCaption = '', currentTitle = '', platform = '', tone = 'personal', format = 'post' }) {
    if (setupHint) throw new AiProviderError(setupHint, 503);
    const prompt = String(topic || '').trim().slice(0, 4_000);
    const caption = String(currentCaption || '').trim().slice(0, 10_000);
    const title = String(currentTitle || '').trim().slice(0, 180);
    if (!prompt && !caption) throw new AiProviderError('Isi topik atau caption terlebih dahulu.', 400);

    const task = format === 'improve'
      ? 'Perbaiki caption yang ada. Pertahankan fakta dan maksudnya; buat lebih jelas, kuat, dan natural.'
      : 'Buat konten sosial media siap edit berdasarkan topik atau brief pengguna.';
    const userInput = [
      `Tugas: ${task}`,
      `Topik/brief: ${prompt || '(gunakan caption yang ada)'}`,
      `Judul saat ini: ${title || '(belum ada)'}`,
      `Caption saat ini: ${caption || '(belum ada)'}`,
      `Platform target: ${platform || 'multi-platform'}`,
      `Nada: ${tone === 'company' ? 'brand/perusahaan' : 'personal, hangat, natural'}`,
    ].join('\n');

    const response = await fetchImpl(chatCompletionsUrl(ai.baseUrl), {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model,
        temperature: 0.7,
        messages: [
          {
            role: 'system',
            content: [
              'Kamu adalah editor konten sosial media berbahasa Indonesia.',
              'Tulis ringkas, konkret, tidak mengarang fakta yang tidak diberikan.',
              'Balas HANYA satu objek JSON valid tanpa markdown dengan schema:',
              '{"title":"string","caption":"string","firstComment":"string","hashtags":["string"]}',
              'Caption harus punya hook, isi bernilai, CTA yang wajar, dan tidak memakai klaim palsu.',
              'Hashtag tanpa tanda #, maksimal 12 item.',
            ].join(' '),
          },
          { role: 'user', content: userInput },
        ],
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (!response.ok) {
      let detail = '';
      try { detail = String((await response.json())?.error?.message || ''); } catch { /* provider may return non-JSON */ }
      throw new AiProviderError(detail ? `Provider AI menolak request: ${detail.slice(0, 240)}` : `Provider AI gagal (${response.status}).`);
    }

    let payload;
    try { payload = await response.json(); } catch { throw new AiProviderError('Provider AI mengirim response tidak valid.'); }
    const content = payload?.choices?.[0]?.message?.content;
    if (typeof content !== 'string') throw new AiProviderError('Provider AI tidak mengirim konten.');
    return parseGeneratedContent(content);
  }

  return { generateContent };
}

module.exports = { createAiProvider, AiProviderError, parseGeneratedContent, aiSetupHint };
