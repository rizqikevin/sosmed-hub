# SosmedHub

Aplikasi lokal pengelolaan & penjadwalan akun media sosial lintas platform yang terinspirasi dari [Postiz](https://postiz.com/), dibangun ringan tanpa Docker/PostgreSQL/Redis sehingga hemat RAM di MacBook Air.

## Fitur Utama

- **Kalender Konten (WIB / UTC+7):** Tampilan Bulan & Minggu, filter platform, klik cepat tanggal kosong, dan seret-lepas (*drag & drop*) untuk memindahkan jadwal antar hari.
- **Multi-Channel Composer + Live Preview:** Tulis caption global atau sesuaikan khusus per platform (Instagram Reels, Facebook Pro, TikTok, Threads, YouTube Shorts, X, LinkedIn) dengan penghitung karakter, deteksi hashtag, peringatan `*markdown*` literal di Instagram, dan pratinjau kartu langsung.
- **Antrean Slot Otomatis:** Atur jadwal mingguan berulang per channel; tombol **Masuk Antrean / Isi Slot Kosong** otomatis memilih slot kosong berikutnya tanpa bentrok.
- **Pustaka Media Lokal:** Unggah gambar/video (PNG, JPG, WebP, GIF, MP4, MOV · maks 50 MB) dengan validasi *magic-byte*, deduplikasi SHA-256, dan pembacaan dimensi/durasi otomatis via `ffprobe`.
- **Impor Paket `Siap Upload/` (Read-Only):** Memindai folder lokal (`IMPORT_BASE_DIR`, default `/Users/mymac/Desktop/Instagram`) untuk memuat `Caption.txt` dan media langsung ke draft composer.
- **Akun & Integrasi Aman:** Default berjalan dalam **Mode Simulasi Aman (Dry-Run)**. Token Meta Graph API tidak pernah disimpan di database atau dikirim ke browser—hanya direferensikan lewat nama environment variable di `.env`. Mendukung Webhook HTTPS bertanda tangan HMAC-SHA256 untuk TikTok/YouTube/X/LinkedIn (mis. via n8n/Make).
- **Ekspor & Cadangan:** Unduh jadwal sebagai CSV (aman dari formula injection) atau backup penuh JSON, serta pulihkan kembali secara atomik.
- **Aktivitas & Metrik Jujur:** Log audit publikasi (hash payload, mode `dry_run`/`live`/`webhook`) dan pencatatan metrik aktual manual dengan kalkulasi Engagement Rate bebas pembagian nol.

## Persyaratan

- Node.js `>= 22.5.0` (diuji pada `v26.10.0` dengan `node:sqlite` bawaan).
- Backend memakai Express 5 untuk routing, middleware, static files, dan error handling.
- Opsional: `ffmpeg`/`ffprobe` untuk deteksi otomatis resolusi dan durasi video.

## Cara Menjalankan

```bash
cd /Users/mymac/Documents/project_kevin/sosmed-hub
npm start
```

Siapkan `.env` dari `.env.example` tanpa menimpa konfigurasi lama. Isi `GOOGLE_CLIENT_ID` dan `GOOGLE_CLIENT_SECRET` untuk klien web khusus SosmedHub. Daftarkan callback `https://sosmedhub.rizqikevin.my.id/auth/google/callback` di Google Cloud. Mulai ulang setelah konfigurasi berubah.

Buka https://sosmedhub.rizqikevin.my.id melalui tunnel ke port 4310. Hanya akun pemilik terverifikasi di `lib/auth.js` yang dapat masuk. Sesi berakhir setelah 12 jam, saat keluar, atau ketika server dimulai ulang. Semua API internal memerlukan sesi, termasuk health dan ekspor. URL media bertanda tangan tetap tersedia hingga kedaluwarsa.

## Struktur Backend

Backend Express berada di `backend/`: `app.js` sebagai entrypoint, `routes/` untuk domain HTTP, dan `http.js` untuk response/error middleware. Modul domain di `lib/` tidak bergantung pada framework.

## Menjalankan Uji Invariant

```bash
npm test
```

## Mengaktifkan Live Publish (Opsional)

1. Salin `.env.example` menjadi `.env`.
2. Ubah `LIVE_PUBLISH_ENABLED=true` dan isi environment variable yang dibutuhkan (mis. `IG_ACCESS_TOKEN`, `FB_PAGE_ACCESS_TOKEN`, `THREADS_ACCESS_TOKEN`, atau `WEBHOOK_SECRET`).
3. Atur mode channel di tab **Akun & Integrasi** dan isi `Account / Page ID` atau `URL Webhook HTTPS`.

> **Catatan:** Instagram Graph API resmi memerlukan URL media publik HTTPS (file lokal perlu diekspos melalui CDN/storage publik). Selama `LIVE_PUBLISH_ENABLED=false`, seluruh eksekusi hanya berjalan sebagai simulasi lokal (`dry_run`).
