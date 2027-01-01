# SYSTEM-DESIGN.md — SosmedHub

Dokumen arsitektur teknis dan kontrak sistem untuk `sosmed-hub`.

## 1. Gambaran Umum Arsitektur
`sosmed-hub` adalah aplikasi web full-stack **local-first** yang terdiri dari:
- **Backend:** Express 5 (`type: commonjs`), Node.js `>=22.5.0`, SQLite built-in (`node:sqlite`), berjalan di port `4310`.
- **Frontend:** React + TypeScript + Vite + Tailwind CSS v4 + `lucide-react`, di-build statis ke `public/react/`.
- **Integrasi & Otomasi:** Meta Graph API (Instagram, Facebook Page, Threads), modul AI & Assistant, Importer bundle lokal (`import/`), serta dukungan container Docker + jaringan `sosmedhub-net` (untuk integrasi seperti n8n).

```text
Browser (Desktop 1440px / Mobile 390px)
        │  HTTP (Port 4310)
        ▼
Express 5 Backend (backend/app.js)
  ├── Static React SPA  ──► public/react/
  ├── REST API          ──► /api/* (workspace, queue, media, channels, meta, importer, assistant, export, demo)
  ├── SQLite Storage    ──► DATA_DIR (/app/data di Docker)
  └── Read-only Import  ──► IMPORT_BASE_DIR (/app/import di Docker)
```

## 2. Struktur Direktori Utama
```text
sosmed-hub/
├── backend/
│   ├── app.js                # Entry point server Express (port 4310)
│   ├── ai.js                 # Utilitas integrasi AI untuk composer
│   ├── assistant-actions.js  # Handler aksi & shortcut Asisten AI
│   ├── assistant-news.js     # Sumber berita/konteks untuk Asisten AI
│   ├── http.js               # Helper HTTP/response Express
│   ├── workspace.js          # Logika workspace, jadwal, antrean, media
│   ├── middleware/
│   │   └── auth.js           # Middleware autentikasi sesi Google & proteksi API
│   └── routes/
│       ├── ai.js             # Endpoint generasi AI composer
│       ├── assistant.js      # Endpoint REST Asisten AI
│       ├── automations.js    # Webhook Meta & CRUD aturan auto-reply/DM
│       ├── channels.js       # Endpoint CRUD channel & slot jadwal
│       ├── media.js          # Upload, streaming, & signed URL media
│       ├── meta.js           # Route OAuth & pengelolaan akun Meta
│       ├── posts.js          # Endpoint CRUD postingan & antrean
│       ├── targets.js        # Endpoint eksekusi target & metrik
│       ├── telegram.js       # Webhook & pengaturan bot Telegram
│       ├── templates.js      # Template konten, niche, & short link /r/:slug
│       └── workspace.js      # Health, bootstrap, importer, export/import, demo
├── lib/                      # Modul domain Node.js murni (tanpa dependensi Express/HTTP server)
│   ├── automations.js        # Logika rule matching, webhook parser, & dispatch reply/DM
│   ├── config.js             # Konfigurasi runtime & konversi zona waktu (WIB/UTC)
│   ├── db.js                 # Skema SQLite bawaan Node (`node:sqlite`) & helper ID
│   ├── export.js             # Ekspor/impor CSV & backup JSON workspace
│   ├── importer.js           # Pemindai & pembaca aman bundle `import/`
│   ├── insights.js           # Normalisasi & auto-sync metrik Meta Graph API
│   ├── media.js              # Validasi magic-bytes, penyimpanan, & HMAC signed URL
│   ├── meta-connect.js       # Vault AES-256-GCM & client OAuth Meta (tanpa route Express)
│   ├── platforms.js          # Spesifikasi & validasi batas per platform
│   ├── scheduler.js          # Alokasi slot & klaim atomik penjadwalan
│   ├── telegram.js           # Client & formatter Telegram Bot API
│   ├── templates.js          # Validasi template, slug pendek, & builder UTM
│   └── publishers/
│       ├── index.js          # Resolver mode publikasi (dry-run/live/webhook) & dispatcher
│       ├── meta.js           # Adapter publikasi Meta Graph API (IG/FB/Threads)
│       └── webhook.js        # Adapter publikasi webhook HTTPS bertanda tangan HMAC
├── frontend/
│   ├── index.html
│   └── src/
│       ├── main.tsx          # Entry React
│       ├── App.tsx           # Layout utama (sidebar desktop, drawer mobile, header, view switcher)
│       ├── index.css         # Tailwind v4 & token tema light/dark
│       ├── components/       # dashboard-boards, app-dialogs, composer-dialog, assistant-board, ui/*
│       ├── hooks/            # use-dashboard.ts, use-assistant.ts
│       └── lib/              # api.ts, assistant.ts, types.ts
├── public/
│   └── react/                # Hasil build produksi frontend (vite build)
├── tests/
│   ├── assistant.test.js     # Test modul assistant
│   ├── frontend.test.js      # Test frontend/helper
│   ├── visual-audit.mjs      # Audit visual & responsif berbasis CDP
│   └── screenshots/          # Output screenshot + audit-report.json
├── data/                     # Database SQLite & file runtime (persisted volume)
├── import/                   # Folder paket konten "Siap Upload" (read-only volume)
├── Dockerfile
├── docker-compose.yml
└── package.json
```

## 3. Arsitektur Frontend & UX
### Navigasi & View
Aplikasi menggunakan single-page view switcher yang dikendalikan oleh state `view` dari `useDashboard()` dan daftar `navItems`:
- `calendar` — Kalender Konten (jadwal lintas platform dalam zona waktu `WIB` / `data.tzLabel`)
- `queue` — Antrean & Draft (termasuk badge `scheduledCount`)
- `media` — Pustaka Media
- `accounts` — Akun & Integrasi (memanggil `loadMetaAccounts()` saat dibuka)
- `analytics` — Aktivitas & Metrik
- `assistant` — Asisten AI
- `importer` — Importer paket Siap Upload ke Composer

### Pola Responsif
- **Desktop (`lg` ke atas, `1440px`):** Sidebar tetap (`fixed inset-y-0 left-0 w-64`) di kiri, konten `<main className="lg:pl-64">`.
- **Mobile (`<lg`, `390px`):** Sidebar desktop disembunyikan. Pengguna membuka drawer slide-over (`role="dialog"`, `aria-modal="true"`) melalui tombol menu (`Menu`/`X` dari `lucide-react`) di `<header>`. Memilih item di drawer otomatis menutup drawer dan berpindah view.
- **Header:** Menggunakan `flex flex-wrap items-center justify-between gap-4` dan container aksi `flex flex-wrap gap-2` agar tidak terjadi horizontal overflow.

### Manajemen Tema
- Kelas `light` atau `dark` dipasang pada `document.documentElement` dan disimpan di `localStorage` dengan key `theme`.
- Seluruh komponen menggunakan CSS variables/tokens dari `frontend/src/index.css` untuk menjaga rasio kontras di kedua tema.

## 4. Arsitektur Backend & Deployment
- **Runtime:** Node.js `>=22.5.0` dalam image `node:22-bookworm-slim` (multi-stage Dockerfile dengan `ffmpeg` dan `ca-certificates` di stage runtime).
- **Port & Network:**
  - Port host/container: `4310:4310`.
  - Docker networks: `default` dan `sosmedhub-net` (eksternal/shared network untuk komunikasi antar-container lokal).
- **Volumes:**
  - `./data:/app/data` (read-write, persistensi SQLite & state)
  - `./import:/app/import:ro` (read-only, sumber aset Siap Upload)
- **Konfigurasi Lingkungan (`.env`):**
  - `NODE_ENV=production`
  - `HOST=0.0.0.0`
  - `PORT=4310`
  - `DATA_DIR=/app/data`
  - `IMPORT_BASE_DIR=/app/import`
  - Pengaturan Meta Graph API & Live Guard (`LIVE_PUBLISH_ENABLED`) dijaga di server agar publikasi langsung tidak berjalan tidak sengaja.

## 5. Strategi Pengujian & Audit Visual
1. **Test fungsional (`npm test`):** Menggunakan built-in Node test runner (`node --test tests/*.test.js`).
2. **Audit visual (`npm run audit:visual`):** Menjalankan `tests/visual-audit.mjs` via Chrome DevTools Protocol (CDP):
   - Mengambil 13 screenshot (`01`–`13`) yang mencakup desktop (`1440x900`, `light` & `dark`), modal (`composer`, `importer`), `assistant`, serta mobile (`390x844`).
   - Memvalidasi ketat `targetWidth` (`scrollWidth <= targetWidth + 1` dan `innerWidth <= targetWidth + 1`) untuk mencegah false negative zoom-out mobile.
   - Memeriksa `brokenImagesCount`, `lowContrastCount` (termasuk elemen `h1, h2, h3, button, a, label, th, td, p, span, badge, card-title, alert`), console errors, page exceptions, dan failed HTTP requests.
