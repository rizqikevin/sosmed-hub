'use strict';

// Only public topic labels can cross the RSS boundary, never free-form model or user text.
const topics = new Set(('media sosial pemasaran digital instagram facebook threads youtube tiktok reels konten kreator video fotografi desain branding bisnis umkm startup ekonomi investasi keuangan properti otomotif mobil motor listrik energi lingkungan teknologi ai kecerdasan buatan komputer laptop baterai gadget smartphone aplikasi software keamanan siber internet pendidikan sekolah belajar karier kesehatan mental olahraga sepak bola lari fitness makanan minuman kuliner kopi teh resep restoran kafe wisata pariwisata travel hotel fashion fesyen skincare kecantikan kosmetik perawatan kulit musik film hiburan budaya seni buku game parenting keluarga anak pertanian peternakan tanaman hewan kucing anjing furnitur interior arsitektur rumah ecommerce penjualan produk lokal sepatu pakaian hijab ramadan lebaran natal liburan').split(' '));

function query(message) {
  const words = message.toLowerCase().replace(/\S*[@:/]\S*/g, ' ').split(/[^\p{L}\d]+/u);
  const selected = [...new Set(words.filter(w => topics.has(w)))].slice(0, 6);
  return selected.join(' ') || 'media sosial';
}

function decode(value) {
  return value.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/&(?:amp|quot|apos|lt|gt|#39);/g,
    entity => ({ '&amp;':'&', '&quot;':'"', '&apos;':"'", '&lt;':'<', '&gt;':'>', '&#39;':"'" })[entity]).trim();
}

async function news(fetchImpl, message) {
  const url = new URL('https://news.google.com/rss/search?hl=id&gl=ID&ceid=ID:id');
  url.searchParams.set('q', query(message));
  const response = await fetchImpl(url.href, { redirect:'error', signal:AbortSignal.timeout(10000) });
  if (!response.ok) throw Error();
  const xml = await response.text();
  const found = new Map();
  for (const [, item] of xml.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi)) {
    const title = decode(item.match(/<title>([\s\S]*?)<\/title>/i)?.[1] || '');
    const link = decode(item.match(/<link>([\s\S]*?)<\/link>/i)?.[1] || '');
    if (!title || title.length > 300 || link.length > 2048 || !URL.canParse(link)) continue;
    const article = new URL(link);
    if (!['https:', 'http:'].includes(article.protocol) || article.username || article.password) continue;
    found.set(article.href, { title, url:article.href });
    if (found.size === 6) break;
  }
  if (!found.size) throw Error();
  return [...found.values()];
}

module.exports = { news };
