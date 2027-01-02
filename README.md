# SosmedHub

Aplikasi **local-first** untuk mengelola, menjadwalkan, dan mengotomatiskan konten lintas platform (Instagram, Facebook Page, Threads, serta channel webhook seperti TikTok/YouTube/X/LinkedIn). Backend memakai **Node.js `>=22.5.0` + Express 5 + SQLite bawaan (`node:sqlite`)**, frontend memakai **React + TypeScript + Vite + Tailwind CSS v4** yang di-build statis ke `public/react/`, dan integrasi otomasi berjalan bersama **self-hosted n8n** lewat Docker Compose.

Mode default aman: `LIVE_PUBLISH_ENABLED=false` (dry-run, tanpa outbound posting).

## Arsitektur

```text
Browser (Desktop 1440px / Mobile 390px, light & dark)
        │  HTTP :4310
        ▼
Express 5 (backend/app.js)
  ├── Static React SPA           ──► public/react/ (hasil npm run frontend:build)
  ├── REST API /api/*            ──► workspace, posts, targets, channels, media,
  │                                  ai, assistant, automations, telegram, meta
  ├── Google OAuth / sesi owner  ──► backend/middleware/auth.js (semua API internal butuh sesi)
  ├── SQLite                     ──► DATA_DIR/sosmed-hub.db + media/
  ├── Import Siap Upload (ro)    ──► IMPORT_BASE_DIR
  ├── Telegram Bot API & webhook ──► /api/telegram/webhook
  └── Meta Graph API + webhook   ──► /api/meta/webhook, OAuth, signed public media
                                       │
        Docker network eksternal sosmedhub-net
                                       ▼
        sosmedhub-n8n (:3.7.7)  ◄──►  sosmedhub-n8n-runners (:3.7.7, external)
        n8n/data (persisten) + n8n/workflows (read-only)
```

### Struktur utama

```text
backend/         # Express 5: app.js, http.js, ai.js, assistant-*.js, routes/*
frontend/        # React + Vite; hasil build masuk ke public/react/
lib/             # Domain tanpa framework: auth, config, db, automations, telegram,
                 # meta-connect, publishers, scheduler, importer, media, export
public/react/    # SPA statis yang dilayani Express & container Docker
n8n/             # docker-compose.yml, .env.example, data/, workflows/, scripts/
tests/           # node --test tests/*.test.js + visual-audit.mjs (CDP)
data/            # SQLite & file runtime (volume persisten)
import/          # Paket "Siap Upload" (di-mount :ro di Docker)
```

### Integrasi Docker Compose

- `docker-compose.yml` membangun image `sosmed-hub:local` (`Dockerfile`, `node:22-bookworm-slim` + `ffmpeg`), mengekspos `4310:4310`, memakai `env_file: .env` dengan override `NODE_ENV=production`, `HOST=0.0.0.0`, `PORT=4310`, `DATA_DIR=/app/data`, `IMPORT_BASE_DIR=/app/import`, volume `./data:/app/data` dan `./import:/app/import:ro`, serta network `default` + `sosmedhub-net`.
- `n8n/docker-compose.yml` memakai image terpin `docker.n8n.io/n8nio/n8n:3.7.7` (`container_name: sosmedhub-n8n`), SQLite (`DB_TYPE=sqlite`), healthcheck `/healthz`, bind lokal `127.0.0.1:${N8N_PORT:-5678}:5678`, `extra_hosts: host.docker.internal:host-gateway`, volume `./data:/home/node/.n8n` dan `./workflows:/workflows:ro`, serta network eksternal **`sosmedhub-net`** (`external: true`).
- Task runner eksternal `n8nio/runners:3.7.7` (`container_name: sosmedhub-n8n-runners`) berjalan sebagai sidecar dengan `N8N_RUNNERS_MODE=external`, `depends_on: n8n: service_healthy`, dan `N8N_RUNNERS_AUTH_TOKEN` bersama.
- Workflow bawaan `n8n/workflows/sosmedhub-webhook-receiver.json` (*SosmedHub Webhook Receiver*) menangani verifikasi HMAC & idempotensi, routing platform (IG Reels/Image, FB Video/Photo/Feed, TikTok, YouTube Shorts, Threads), dan handoff ke n8n/SosmedHub.

## Fitur Utama

- **Kalender Konten (WIB / UTC+7):** Tampilan Bulan & Minggu, filter platform, klik cepat tanggal kosong, *drag & drop* antar hari.
- **Multi-Channel Composer + Live Preview:** Caption global atau per channel (Instagram Reels, Facebook Pro, TikTok, Threads, YouTube Shorts, X, LinkedIn), penghitung karakter, deteksi hashtag, peringatan `*markdown*` literal di Instagram, komentar pertama, dan pratinjau langsung.
- **Antrean Slot Otomatis:** Jadwal mingguan berulang per channel; **Masuk Antrean / Isi Slot Kosong** memilih slot kosong berikutnya tanpa bentrok.
- **Pustaka Media Lokal:** Unggah gambar/video (PNG, JPG, WebP, GIF, MP4, MOV · maks 50 MB) dengan validasi *magic-byte*, deduplikasi SHA-256, serta pembacaan dimensi/durasi via `ffprobe`.
- **Impor Paket `Siap Upload/` (Read-Only):** Memindai `IMPORT_BASE_DIR` untuk memuat `Caption.txt` dan media ke draft composer.
- **Akun & Integrasi:** OAuth Meta (Facebook Page & Instagram profesional, Threads) dengan token tersimpan di vault lokal terenkripsi (`META_VAULT_KEY`); mode channel `dry_run`, `live`, atau `webhook` (HMAC-SHA256), serta URL media publik bertanda tangan `/api/public/media/:id/:exp/:sig/:filename`.
- **Asisten AI (Chat & Planner):** Endpoint OpenAI-compatible (`/responses` dengan `web_search`, fallback `/chat/completions` + berita RSS) untuk chat, riset/sumber, rencana konten 7 hari yang dapat dikonfirmasi menjadi draft, dan *action shortcuts* (penjadwalan, publish, metrik, channel, slot, impor, demo). Semua aksi butuh konfirmasi terpisah dengan tingkat risiko; aksi berisiko tinggi wajib konfirmasi eksplisit. Kunci AI hanya di server.
- **Bot Telegram & Workflow:** Webhook `/api/telegram/webhook` dengan `X-Telegram-Bot-Api-Secret-Token`, allowlist chat/user, deduplikasi `update_id`, serta notifikasi publikasi. Perintah: `/status`, `/antrean`, `/jadwal Judul | YYYY-MM-DD HH:mm|next | Caption`, `/batal <id|nomor>`, `/hapus <id|nomor>` (konfirmasi 2 langkah), `/riset <topik>`, `/run`, `/ai <pesan>` (pesan teks biasa juga masuk ke Asisten AI), `/ya`, `/ya konfirmasi`, `/tidak`, `/reset`, `/help`.
- **Auto-Reply & DM Instagram / Facebook:** Aturan keyword (`word`/`contains`/`exact`/`starts_with`), prioritas, cooldown, filter komentar top-level dan media tertentu; balas komentar dan/atau kirim DM beserta link. Menerima Meta webhook `GET/POST /api/meta/webhook` (challenge `META_WEBHOOK_VERIFY_TOKEN` + verifikasi `X-Hub-Signature-256`), dilengkapi simulator dry-run (`/api/automations/simulate`), status/rules/logs (`/api/automations/*`), dan notifikasi Telegram.
- **Ekspor & Cadangan:** CSV jadwal (aman dari formula injection), backup penuh JSON, dan pemulihan atomik.
- **Aktivitas & Metrik Jujur:** Log audit publikasi (hash payload, mode `dry_run`/`live`/`webhook`) dan pencatatan metrik aktual manual dengan Engagement Rate bebas pembagian nol.

## Konfigurasi Environment

Salin `.env.example` → `.env` dan `n8n/.env.example` → `n8n/.env`, lalu isi nilai asli secara lokal. **Jangan pernah commit `.env`, `n8n/.env`, `data/`, atau `n8n/data/`, dan jangan menaruh secret di README atau log.**

### `.env` (root) — seluruh variabel dari `.env.example`

| Grup | Variabel | Catatan / Default |
|---|---|---|
| Login Google | `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Wajib untuk login pemilik; callback `https://sosmedhub.rizqikevin.my.id/auth/google/callback` |
| Server & zona waktu | `PORT` (`4310`), `HOST` (`127.0.0.1`), `TZ_OFFSET_MINUTES` (`420` = WIB) | Di Docker di-override ke `HOST=0.0.0.0`; `DATA_DIR` di-set `/app/data` oleh `docker-compose.yml` |
| Live Guard | `LIVE_PUBLISH_ENABLED` (`false`) | Harus `"true"` secara eksplisit untuk publikasi nyata |
| AI (OpenAI-compatible) | `AI_BASE_URL` (`https://api.openai.com/v1`), `AI_API_KEY`, `AI_MODEL` (`gpt-4o-mini`), `AI_TIMEOUT_MS` (`45000`) | Server-side saja; mendukung OpenAI, 9router, atau gateway kompatibel |
| Meta Graph & media publik | `META_GRAPH_VERSION` (`v27.0`), `PUBLIC_BASE_URL`, `PUBLIC_MEDIA_SECRET`, `PUBLIC_MEDIA_TTL_SEC` (`3600`) | `PUBLIC_BASE_URL` wajib untuk publikasi Meta langsung; bila `PUBLIC_MEDIA_SECRET` kosong, fallback ke `WEBHOOK_SECRET`; keduanya kosong ⇒ `/api/public/media/*` gagal tertutup (403) |
| OAuth & vault Meta | `META_VAULT_KEY`, `META_APP_ID`, `META_APP_SECRET`, `META_CONFIG_ID`, `THREADS_APP_ID`, `THREADS_APP_SECRET` | `META_VAULT_KEY` = kunci lokal 32 byte (`openssl rand -base64 32`), dibuat sekali |
| Token Meta opsional | `IG_ACCESS_TOKEN`, `IG_USER_ID`, `FB_PAGE_ACCESS_TOKEN`, `FB_PAGE_ID`, `THREADS_ACCESS_TOKEN`, `THREADS_USER_ID` | Direferensikan oleh nama di Akun & Integrasi, tidak pernah dikirim ke UI |
| Webhook & n8n | `WEBHOOK_SECRET`, `ALLOW_LOCAL_WEBHOOKS` (`false`), `WEBHOOK_LOCAL_MEDIA_BASE` | `WEBHOOK_SECRET` harus sama dengan `SOSMEDHUB_WEBHOOK_SECRET` di `n8n/.env`; URL webhook non-HTTPS publik tetap diblokir meski `ALLOW_LOCAL_WEBHOOKS=true`; `WEBHOOK_LOCAL_MEDIA_BASE` dipakai saat n8n lokal mengunduh media (mis. `http://host.docker.internal:4310`) |
| Importer | `IMPORT_BASE_DIR` (`/Users/mymac/Desktop/Instagram`) | Folder lokal "Siap Upload" (read-only di Docker) |
| Telegram Bot | `TELEGRAM_ENABLED` (`false`), `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`, `TELEGRAM_ALLOWED_USER_IDS`, `TELEGRAM_WEBHOOK_SECRET` | `TELEGRAM_ALLOWED_USER_IDS` dipisah koma; jika kosong hanya `TELEGRAM_CHAT_ID` yang diizinkan; `TELEGRAM_WEBHOOK_SECRET` wajib untuk `/api/telegram/webhook` dan harus sama dengan `secret_token` saat `setWebhook` |
| Meta Webhook Auto-Reply | `META_WEBHOOK_VERIFY_TOKEN`, `META_WEBHOOK_APP_SECRET`, `META_WEBHOOK_BASE_URL` | `META_WEBHOOK_VERIFY_TOKEN` untuk challenge GET; `META_WEBHOOK_APP_SECRET` untuk `X-Hub-Signature-256` (fallback ke vault / `META_APP_SECRET`); `META_WEBHOOK_BASE_URL` fallback ke `PUBLIC_BASE_URL` |

### `n8n/.env` — seluruh variabel dari `n8n/.env.example`

| Variabel | Catatan / Default |
|---|---|
| `N8N_PORT` (`5678`), `N8N_HOST` (`localhost`), `N8N_PROTOCOL` (`http`), `N8N_WEBHOOK_URL` (`http://localhost:5678/`) | Di produksi pakai URL HTTPS Cloudflare Tunnel dengan trailing slash |
| `N8N_ENCRYPTION_KEY` | Wajib; menjaga credential terenkripsi di `n8n/data`. Hilang ⇒ credential tidak terbaca |
| `SOSMEDHUB_WEBHOOK_SECRET` | **Harus sama** dengan `WEBHOOK_SECRET` di `../.env` |
| `N8N_RUNNERS_AUTH_TOKEN` | Token bersama antara `sosmedhub-n8n` dan `sosmedhub-n8n-runners` |
| `META_GRAPH_VERSION` (`v27.0`), `IG_USER_ID`, `IG_ACCESS_TOKEN`, `FB_PAGE_ID`, `FB_PAGE_ACCESS_TOKEN`, `THREADS_USER_ID`, `THREADS_ACCESS_TOKEN` | Opsional, dipakai workflow *SosmedHub Webhook Receiver* (tidak ditaruh di JSON workflow) |

Selain dari `.env`, `n8n/docker-compose.yml` menetapkan langsung `N8N_BLOCK_ENV_ACCESS_IN_NODE=false`, `NODE_FUNCTION_ALLOW_BUILTIN=crypto`, `N8N_RUNNERS_MODE=external`, `N8N_RUNNERS_BROKER_LISTEN_ADDRESS=0.0.0.0`, `DB_TYPE=sqlite`, `NODE_OPTIONS=--max-old-space-size=512`, `EXECUTIONS_DATA_PRUNE=true`, `EXECUTIONS_DATA_MAX_AGE=168`, `N8N_ENFORCE_SETTINGS_FILE_PERMISSIONS=true`, serta `TZ`/`GENERIC_TIMEZONE=Asia/Jakarta`.

## Cara Menjalankan

### Lokal (tanpa Docker)

```bash
cd /Users/mymac/Documents/project_kevin/sosmed-hub
npm start              # produksi: http://localhost:4310
npm run dev            # watch backend
npm run frontend:dev   # dev server Vite
npm run frontend:build # build frontend ke public/react/
```

Siapkan `.env` tanpa menimpa konfigurasi lama dan isi `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET`. Hanya akun pemilik terverifikasi di `backend/middleware/auth.js` yang dapat masuk; semua API internal memerlukan sesi. Untuk akses HTTPS, arahkan tunnel (mis. Cloudflare Tunnel) ke port `4310`.

### Docker Compose

```bash
# Pastikan network eksternal sosmedhub-net ada (dibuat otomatis oleh compose root)
docker network create sosmedhub-net 2>/dev/null || true

docker compose up -d --build
docker compose ps && docker compose logs --tail=30 sosmed-hub

# n8n + task-runner (image terpin 3.7.7)
docker compose -f n8n/docker-compose.yml pull n8n
docker compose -f n8n/docker-compose.yml up -d n8n
```

> **Penting:** `n8n/data/` berisi database SQLite & credential terenkripsi n8n. Jangan menghapusnya saat recreate/pull image; demikian pula `data/` untuk SQLite SosmedHub.

## Pengembangan & Pengujian

| Tujuan | Perintah |
|---|---|
| Unit & integration test (Node test runner) | `npm test` |
| Lint frontend (ESLint) | `npm --prefix frontend run lint` |
| Typecheck frontend (`tsc --noEmit`) | `npm --prefix frontend run typecheck` |
| Build frontend (`tsc -b && vite build` → `public/react/`) | `npm --prefix frontend run build` (atau `npm run frontend:build`) |
| Audit visual & responsif (CDP: 1440px/390px, light/dark) | `npm run audit:visual` |
| Rebuild & jalankan container utama | `docker compose up -d --build` |
| Pull & recreate container n8n | `docker compose -f n8n/docker-compose.yml pull n8n && docker compose -f n8n/docker-compose.yml up -d n8n` |

Setelah mengubah `frontend/`, wajib build ulang ke `public/react/` dan menjalankan `npm run audit:visual` (seluruh view `[OK]`, tanpa overflow/console error/failed request). Lihat `AGENT.md` dan `SYSTEM-DESIGN.md` untuk kontrak pengembangan lengkap.

## Catatan Keamanan

- **`N8N_BLOCK_ENV_ACCESS_IN_NODE=false`** memberi izin Code node membaca `$env` (termasuk kredensial yang diinjeksikan compose); **`NODE_FUNCTION_ALLOW_BUILTIN=crypto`** diperlukan agar Code node dapat memverifikasi tanda tangan HMAC-SHA256. Keduanya hanya aman pada instance n8n lokal/private: port tetap di-bind `127.0.0.1`, ekspos keluar hanya melalui Cloudflare Tunnel atau Tailscale, dan jangan berikan akses editor ke pihak lain.
- **Rotasi credential sebelum produksi:** putar `N8N_ENCRYPTION_KEY`, `N8N_RUNNERS_AUTH_TOKEN`, `SOSMEDHUB_WEBHOOK_SECRET`/`WEBHOOK_SECRET`, `TELEGRAM_WEBHOOK_SECRET` dan token bot Telegram, `META_VAULT_KEY` beserta token OAuth/Meta, `AI_API_KEY`, serta `GOOGLE_CLIENT_SECRET`. Pastikan `WEBHOOK_SECRET` dan `SOSMEDHUB_WEBHOOK_SECRET` tetap sinkron setelah rotasi; mengganti `N8N_ENCRYPTION_KEY` membuat credential lama di n8n tidak terbaca.
- Token Meta manual dari `.env` tidak pernah disimpan di database atau dikirim ke browser—hanya direferensikan lewat nama variabel environment—sedangkan token OAuth Meta disimpan terenkripsi AES-256-GCM di tabel `meta_vault` SQLite menggunakan `META_VAULT_KEY` (dan tetap tidak pernah dikirim ke browser). Ekspor JSON tidak menyertakan token. `LIVE_PUBLISH_ENABLED=false` menjaga seluruh publikasi tetap simulasi; URL media publik hanya valid selama `PUBLIC_MEDIA_TTL_SEC` dan ditolak (403) bila secret tidak dikonfigurasi.

## Publikasi Meta Langsung (Opsional)

1. Isi `META_APP_ID`/`META_APP_SECRET` (dan `META_CONFIG_ID` bila memakai Facebook Login for Business), `THREADS_APP_ID`/`THREADS_APP_SECRET`, `META_VAULT_KEY`, `PUBLIC_BASE_URL`, `PUBLIC_MEDIA_SECRET`, lalu set `LIVE_PUBLISH_ENABLED=true`.
2. Di **Akun & Integrasi**, hubungkan akun Meta. Callback Facebook & Instagram: `https://sosmedhub.rizqikevin.my.id/auth/meta/facebook/callback` (izin `pages_show_list`, `pages_read_engagement`, `pages_manage_posts`, `instagram_basic`, `instagram_content_publish`). Callback Threads: `https://sosmedhub.rizqikevin.my.id/auth/meta/threads/callback` (izin `threads_basic`, `threads_content_publish`).
3. Aktifkan channel live per akun tujuan, periksa nama & mode sebelum menjadwalkan, dan simpan `META_VAULT_KEY` terpisah dari backup database. Cabut akses di Meta untuk membatalkan izin aplikasi di sisi penyedia; jika token kedaluwarsa, hubungkan ulang akun yang sama dan periksa status sebelum mengulang pengiriman yang tidak pasti.

### Carousel AI

Buka **Carousel AI**, pilih channel aktif Instagram (2–10 slide) atau Threads (2–20 slide), lalu masukkan brief. Asisten melakukan riset dengan konfigurasi AI di atas dan menampilkan sumber. Periksa sumber serta edit judul, isi, arahan visual, dan urutan slide sebelum merender pratinjau.

Di server, isi `IMAGE_AI_BASE_URL`, `IMAGE_AI_API_KEY`, dan `IMAGE_AI_MODEL` seperti contoh di [.env.example](.env.example). Provider harus menerima `POST /images/generations` bergaya OpenAI, mendukung ukuran `1024x1024` dan `1024x1536`, serta mengembalikan `data[0].b64_json` berisi PNG, JPEG, atau WebP (maksimal 12 MB). Gunakan HTTPS atau HTTP untuk loopback. Base URL harus menyertakan prefix API, misalnya `https://api.openai.com/v1`. Atur `IMAGE_AI_TIMEOUT_MS` bila diperlukan.

Aktifkan `IMAGE_AI_EDITS=true` jika model/provider menerima `POST /images/edits` dengan multipart `image[]`. Pengaturan ini memungkinkan edit ilustrasi, referensi gambar pustaka, dan penggunaan ilustrasi lain sebagai acuan konsistensi visual. Provider gambar menerima arahan visual, palet, dan gambar referensi yang dipilih. Gunakan referensi yang boleh dikirim ke provider. Provider hanya-generasi tetap mendukung pembuatan ulang tiap slide dengan arahan visual dan palet yang sama.

Pratinjau memakai teks yang dirender di browser ke PNG 1080×1080 atau 1080×1350. Aplikasi menyimpan PNG yang sama ke Pustaka Media sesuai urutan pratinjau. Kegagalan gambar pada satu slide dapat dicoba ulang. Ilustrasi yang sudah dibuat tetap tersedia di pustaka. Proyek yang sedang disusun bertahan saat berpindah halaman dalam aplikasi dan perlu disimpan sebelum memuat ulang browser.

Centang persetujuan setelah memeriksa pratinjau. Simpan profil gaya bila ingin memilihnya kembali. Profil menyimpan palet, tipografi, layout, rasio, dan ID referensi gambar. Penyimpanan ulang membuat versi baru, sementara snapshot awal draft menyimpan salinan pengaturan dan versi profil yang digunakan. Profil dan snapshot ada di SQLite dan belum ikut ekspor JSON workspace. Pertahankan gambar referensi di pustaka agar profil dapat dipakai kembali.

Tombol **Simpan draft carousel** hanya membuat draft. Gunakan **Antrean & Draft** untuk mengatur jadwal atau menerbitkan melalui alur konfirmasi dan pengaman publikasi aplikasi.

Untuk carousel foto produk, pilih **Riset dan susun naskah** atau **Tulis naskah manual**. Di tiap slide, unggah PNG, JPG, atau WebP hingga 12 MB, atau pilih foto dari Pustaka Media. **Pakai foto asli** menampilkan foto utuh atau memotong bagian tengah sesuai bingkai. Canvas menambahkan teks pada pratinjau dan menyimpan PNG yang sama. Alur naskah manual dan foto asli dapat digunakan tanpa provider AI. Melepas referensi hanya memutus pilihan di slide. Foto dan gambar aktif tetap tersedia.

**Buat gambar dari referensi** mengirim foto beserta arahan edit slide ke provider saat dukungan edit aktif. Misalnya, minta perubahan latar dan pencahayaan dengan bentuk, port, dan warna laptop tetap sama. Tinjau hasilnya karena provider dapat mengubah detail. Jika itu terjadi, gunakan kembali foto asli atau **Gambar sebelumnya**.

Pilih **Modern Tech** untuk palet graphite, putih dingin, aksen biru elektrik, Geist, dan grid foto produk. Gunakan headline singkat untuk menjaga ruang baca. **Salin ke profil kustom** membuat profil baru dengan nama pilihan Anda. Preset bawaan dan profil lain tetap tersedia.
