# AGENT.md — SosmedHub

Panduan wajib bagi setiap agen AI atau developer yang melanjutkan pengembangan `sosmed-hub`. Baca dokumen ini dan `SYSTEM-DESIGN.md` sebelum mengubah kode.

## 1. Tujuan & Prinsip Utama
- **Local-first social media scheduler & content workspace** (terinspirasi dari Postiz) untuk manajemen lintas platform (Instagram, Facebook Page, Threads).
- **Bahasa UI & pesan user:** Bahasa Indonesia yang ringkas, jelas, dan teknis tanpa basa-basi.
- **Keamanan & Live Guard:** Mode default harus aman (`LIVE_PUBLISH_ENABLED` dijaga ketat). Jangan pernah menghapus guard publikasi langsung atau membocorkan `.env`/token Meta ke log, frontend, maupun commit.
- **Konsistensi visual & responsif:** Semua perubahan UI wajib bekerja mulus di desktop (`1440px`) dan mobile (`390px`) pada mode `light` maupun `dark`.

## 2. Perintah Standar (Commands)
Selalu jalankan dari root repo `/Users/mymac/Documents/project_kevin/sosmed-hub`:

| Tujuan | Perintah |
|---|---|
| Jalankan backend dev (watch) | `npm run dev` |
| Jalankan backend produksi | `npm start` |
| Dev server frontend | `npm run frontend:dev` |
| Build frontend ke `public/react/` | `npm run frontend:build` |
| Jalankan unit/integration test | `npm test` |
| Jalankan audit visual (CDP/Chrome) | `npm run audit:visual` |
| Rebuild & jalankan container Docker | `docker compose up -d --build` |
| Cek status & log container | `docker compose ps && docker compose logs --tail=30 sosmed-hub` |

## 3. Aturan Kerja & Workflow Wajib
1. **Frontend changes = wajib build ulang:** Setelah mengedit file di `frontend/`, selalu jalankan `npm run frontend:build`. Hasil build masuk ke `public/react/` dan ikut dilayani backend Express serta Docker.
2. **UI/Layout changes = wajib audit visual:** Setelah build ulang, jalankan `npm run audit:visual`. Pastikan seluruh view berstatus `[OK]`:
   - `overflow=false` (baik `scrollWidth` maupun `innerWidth` tidak melebihi `targetWidth + 1` di `1440` dan `390`).
   - `brokenImg=0`, `lowContrast=0`.
   - `Console errors: 0`, `Page exceptions: 0`, `Failed HTTP requests: 0`.
3. **Header & Navigasi Mobile:**
   - Sidebar `<aside>` desktop memakai `hidden ... lg:flex`.
   - Pada viewport `<lg`, navigasi **wajib** melalui tombol menu + drawer mobile (`mobileNavOpen` di `frontend/src/App.tsx`).
   - Container tombol aksi di `<header>` wajib menggunakan `flex-wrap` agar tidak memicu horizontal overflow di layar `390px`.
4. **Tema (`light` / `dark`):**
   - Kelas tema dikelola di `document.documentElement` (`light`/`dark`) dan disinkronkan dengan `localStorage.getItem('theme')`.
   - Gunakan token CSS Tailwind v4/shadcn (`bg-background`, `text-foreground`, `bg-sidebar`, `text-muted-foreground`, dll.) — hindari hardcoded warna yang merusak kontras di salah satu tema.
5. **Backend & Data:**
   - Backend menggunakan **CommonJS** (`"type": "commonjs"` di `package.json`) dan Node.js `>=22.5.0` (menggunakan SQLite bawaan Node).
   - Jangan mengubah struktur `data/` atau menghapus data pengguna secara destruktif tanpa konfirmasi.
   - Folder `import/` di-mount `:ro` (read-only) di dalam Docker.
6. **Git & Deployment:**
   - **Wajib branching (dilarang edit `main` langsung):** Setiap perubahan kode, konfigurasi, maupun dokumentasi wajib dikerjakan di branch fitur/fix terpisah dari `main` (contoh: `feat/nama-fitur`, `fix/nama-bug`). Jangan pernah melakukan edit langsung, commit langsung, atau merge ke `main` sebelum direview pengguna.
   - Jangan pernah commit file `.env`, `data/`, atau `tests/screenshots/` jika tidak diminta.
   - Gunakan format commit yang jelas (contoh: `feat(ui,audit): ...`, `fix(backend): ...`).
   - Jika diminta deploy lokal, jalankan `docker compose up -d --build` setelah semua perubahan frontend ter-build dan terverifikasi.

## 4. Checklist Sebelum Menyatakan Selesai
- [ ] `npm run frontend:build` sukses (`exit_code: 0`) jika ada perubahan di `frontend/`.
- [ ] `npm test` lulus jika ada perubahan logika backend/helper/frontend test.
- [ ] `npm run audit:visual` seluruh view `[OK]` jika ada perubahan UI/CSS/layout.
- [ ] Tidak ada error konsol, page exception, atau request HTTP gagal.
- [ ] Commit bersih dan perubahan Docker sudah di-rebuild bila relevan.
