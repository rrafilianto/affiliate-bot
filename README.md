# Shopee Affiliate Bot (Telegram → 9Router AI → Supabase → Threads & X)

Bot affiliate Shopee berbasis **Node.js + TypeScript** yang berjalan di VPS menggunakan **PM2** (tanpa perlu website).

## Fitur Utama
- **Input Terstruktur + Foto Produk Asli / Carousel via Telegram (Whitelist User ID):**
  - Kirim **1 foto produk asli** atau **album 2–10 foto (Carousel Threads & hingga 4 foto di X)** dengan format standar (`/format` untuk template siap copy):
    ```text
    Nama: Earbuds Wireless ANC Pro
    Harga Asli: 299k
    Harga Promo: 149k
    Catatan: baterai awet 30 jam, bass mantap
    Link: https://s.shopee.co.id/xxxx
    ```
  - Pada mode **Carousel**, Slide 1 otomatis dirender sebagai banner (harga/diskon) dan Slide 2 dst. tampil sebagai foto produk asli bersih.
  - Mendukung produk **diskon maupun non-diskon** (untuk non-diskon cukup hapus baris `Harga Promo:`), pengiriman teks format dulu baru kirim foto/albumnya, **atau tanpa gambar sama sekali (Teks Only)** lewat tombol `📝 Lanjut Tanpa Gambar`.
- **Riset Produk Viral Gratis (`/trending [niche]`) & Stok Konten (`/stok`):**
  - Menggunakan **YouTube Data API v3** (gratis) + **Google Trends Indonesia RSS** (gratis tanpa API key) lalu dirangkum oleh AI 9Router menjadi daftar produk yang lagi ramai dibahas 7 hari terakhir lengkap dengan tombol shortcut niche & cache 15 menit.
  - Perintah `/stok [1-6] [topik]` langsung membuat beberapa draft organik sekaligus (rotasi Obrolan, Spill, & Utas Cerita dari produk berbeda) lengkap dengan tombol **`✅ Masuk Antrean Semua`**, dan tiap draft `/diskusi` (Obrolan, Spill, maupun Utas Cerita) mendukung tombol **`🔄 Ganti Produk/Ide`**, **`🎯 Ganti Topik`** manual, serta tombol opsional **`🔗 + Link Reply`** & **`🖼 + Foto Reply`** (1–10 foto asli polos pada reply penutup).
  - Perintah `/balas` (**Asisten Balas Cepat**): kirim teks atau screenshot post Threads orang lain → AI menghasilkan 3 opsi balasan siap tap-copy (**Santai**, **Lucu/Witty**, **Membantu/Solusi**, mendukung sisip link halus di opsi ke-3 bila disertakan).
  - Perintah `/komen` (**Monitor & Balas Komentar Masuk**): cek otomatis tiap 2–3 jam (jam aktif `07:00–23:00`, post 7 hari terakhir, maks 10 notif per siklus & sisanya aman ke siklus berikutnya) → AI siapkan draf balasan + tombol **`✅ Kirim Balasan`** / **`🔄 Ganti Draf`** / **`✏️ Edit`** / **`❌ Abaikan`**.
- **Auto Caption & Auto Banner:**
  - Caption Threads & X dibuat otomatis oleh **9Router** (`OpenAI-compatible`) menggunakan prompt dinamis di Supabase.
  - Banner dirender ringan (`satori` + `@resvg/resvg-js` + `sharp`, aksen Shopee `#EE4D2D`) dengan 3 pilihan gaya:
    - **Gaya B (Default):** Minimalis / Organik Threads look (`1080×1350`)
    - **Gaya A:** Kartu Promo lengkap (`1080×1350`)
    - **Gaya P (Polos):** Foto produk asli 100% bersih tanpa badge/teks harga (cocok untuk A/B/C test reach organik di Threads)
  - Upload banner otomatis ke **Supabase Storage** public bucket `banners` (untuk memenuhi syarat public HTTPS `image_url` Threads API).
- **Eksperimen A/B Lengkap:**
  - Ganti **Gaya Banner (B/A/P)**, **Posisi Foto & Link (`Caption` / `Reply Link` / `Reply Semua`: Post Utama Teks Only + Foto/Carousel & Link di Reply 1)**, **Gaya Caption (`variatif` / `santai` / `to_the_point`)**, dan **Topic Tag (ON/OFF)** langsung dari tombol preview Telegram atau via `/setting`.
  - Dilengkapi **10 variasi template reply link** anti-spam bawaan di Supabase.
- **Scheduler Dinamis, Smart Mixing & Laporan Insights:**
  - **Smart Queue Mixing (`ON` default):** Otomatis menyelang-seling post *Produk* dan *Diskusi/Spill/Cerita* pada prioritas yang sama (bisa di-toggle di `/setting`, dan item yang dinaikkan via tombol `⬆️` di `/antrean` tetap diutamakan).
  - **07:30**: **Auto-Fill Pagi (`ON` default, bisa di-toggle di `/setting`)** otomatis melengkapi slot kosong hari itu dengan rotasi acak 3 mode organik (*Obrolan / Spill / Utas Cerita*) dari produk trending langsung masuk antrean, lalu mengirim Rangkuman "Best Deal" hari ini + tombol cepat (`💬 Diskusi`, `🎯 Spill`, `📖 Utas Cerita`, `🔥 Trending`, `📦 Stok 3`, `📋 Antrean`).
  - **08:00, 12:00, 19:30**: Auto-post dengan **random jitter** (default `0–10` menit agar natural), **auto-retry 1x** untuk error 5xx/timeout sementara, dan **proteksi anti-post-dobel** jika reply utas gagal di tengah jalan.
  - **21:00**: Sinkron metrik **Threads Insights API** (`views, likes, replies, reposts, quotes, shares`) + laporan A/B lengkap dengan breakdown **3 Mode Diskusi** & **🏆 Top 3 Post Terbaik**.
  - **Harian & Mingguan**: Pengecekan/auto-refresh **Threads Long-Lived Token** + peringatan dini H-7 (harian 03:00), dan **Auto-Cleanup** draft menggantung (>24 jam) serta file Storage post lama (>14 hari) tiap Minggu 03:30.
- **Siap X (Twitter):** Tinggal isi `X_*` dan ubah `ENABLE_X=true` di `.env` kapan pun siap.

---

## 1. Setup Environment (`.env`)

Salin `.env.example` menjadi `.env` lalu isi nilainya:

```bash
cp .env.example .env
```

> **Supabase:** Schema database (`bot_settings`, `queue_items`, `post_logs`, `app_tokens`) dan Storage bucket publik `banners` sudah diterapkan langsung ke project Supabase **`affiliates`** (`https://lmyyljbtwrpahdkaatpp.supabase.co`). Anda cukup mengisi `SUPABASE_SECRET_KEY` (`sb_secret_...`) dari **Project Settings → API Keys → Publishable and secret API keys** di dashboard Supabase *(jangan pakai `sb_publishable_...` karena tabel memakai RLS backend-only)*.

---

## 2. Panduan Ambil Threads API Token (Tanpa Perlu Meta App Review)

Karena bot hanya dipakai untuk **akun Threads Anda sendiri**, cukup gunakan **Development Mode** + **User Token Generator**:

1. Buka [Meta for Developers](https://developers.facebook.com/) → **Create App** → pilih use case **Access the Threads API** → beri nama app.
2. Di dashboard app, buka **Use cases → Customize (Access the Threads API) → Permissions**, lalu aktifkan 3 permission ini:
   - `threads_basic`
   - `threads_content_publish`
   - `threads_manage_insights`
3. Buka **App roles → Roles → Add People**, pilih **Threads Tester**, lalu masukkan username akun Threads Anda.
4. Buka aplikasi/web **Threads** Anda → **Settings → Account → Website permissions → Invitations**, lalu **Accept** undangan tester tersebut.
5. Kembali ke Meta App Dashboard → **Use cases → Customize (Access the Threads API) → Settings**, scroll ke **User Token Generator** → klik **Generate Token** di samping akun Threads Anda.
6. Token yang dihasilkan (`THAA...` / `THQ...`) sudah langsung berupa **Long-Lived Token (60 hari)**. Anda bisa verifikasi masa berlakunya di [Access Token Debugger](https://developers.facebook.com/tools/debug/accesstoken/) atau tes via:
   ```bash
   curl "https://graph.threads.net/v1.0/me?fields=id,username&access_token=TOKEN_ANDA"
   ```
7. Masukkan token tersebut ke `.env` (`THREADS_ACCESS_TOKEN=...`).
   Saat bot pertama kali berjalan, token otomatis disimpan ke tabel Supabase `app_tokens` dan **di-refresh otomatis setiap minggu** sebelum masa berlaku 60 hari habis.

---

## 3. Menjalankan Lokal & Deploy di VPS (PM2)

```bash
# Install dependencies
npm install

# Build TypeScript
npm run build

# Jalankan test
npm test

# Jalankan di VPS dengan PM2
mkdir -p logs
pm2 start ecosystem.config.cjs
pm2 save
pm2 logs shopee-affiliate-bot
```

---

## 4. Perintah Telegram
- `/help` — Panduan cara input & semua perintah
- `/format` — Template format pengiriman produk siap copy
- `/trending [niche]` — Riset produk viral 7 hari terakhir (YouTube ID + Google Trends ID) dengan tombol pilih niche
- `/diskusi [spill|cerita] [topik]` — Buat post obrolan organik, `spill` (minta rekomendasi), atau `cerita` (utas 4 bagian) — opsional tambah link & foto polos di reply penutup
- `/stok [1-6] [topik]` — Buat 3–6 draft organik sekaligus dari produk tren berbeda + tombol masukkan semua ke antrean
- `/balas [teks]` — Asisten balas cepat post Threads orang lain (mendukung teks & screenshot)
- `/komen` — Scan & balas komentar masuk di postinganmu dengan konteks riwayat saling balas
- `/antrean` — Kelola & edit antrean aktif atau item gagal (tombol Edit `✏️` / `/antrean edit ID`, Prioritas `⬆️`, Post `🚀`, Retry `🔁`, & Hapus `🗑`)
- `/report [1-90]` — Tarik metrik Threads Insights (avg & total), perbandingan A/B, & Top 3 Post Terbaik (default 7 hari, tombol 7/14/30 hari)
- `/test [ai|threads|trend]` — Tes koneksi Supabase, AI (Caption & Vision), Threads API, YouTube & Google Trends
- `/cleanup` — Bersihkan draft menggantung (>24 jam) & file Storage post lama (>14 hari) secara manual
- `/setting` — Atur jadwal, timezone, jitter, auto-fill pagi, smart mix, gaya banner, posisi foto/link, warna, prompt AI, template reply, & monitor komentar
