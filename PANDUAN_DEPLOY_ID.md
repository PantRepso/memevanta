# Panduan Deploy MEMEVANTA V3.5 (GitHub + Cloudflare Workers, gratis, jalan 24 jam)

Versi ini memakai **Workers Builds** (*Deploy command: `npx wrangler deploy`*). Biarkan perintah itu apa adanya.

## Apa yang berubah di V3.5 (kenapa screener sekarang langsung muncul)

Sebelumnya setiap browser mengambil data GeckoTerminal sendiri dengan jeda ±15 detik per feed, sehingga tabel butuh beberapa menit untuk penuh dan mudah kena batas 429. Sekarang:

1. **Cron Trigger** (tiap menit, jalan walau tidak ada yang membuka situs) memanggil **Hub** (Durable Object gratis).
2. Hub mengambil feed GeckoTerminal (Solana, Base, BNB, Ethereum: pool baru + trending + pencarian bergilir) dan Jupiter, lalu menyimpan snapshot-nya.
3. Browser membaca snapshot lewat `/api/feed` → **tabel terisi < 1 detik** dan diperbarui tiap 30 detik. PumpPortal tetap live lewat WebSocket di browser.
4. Hub satu-satunya yang memanggil provider, dengan batas global (GeckoTerminal maksimal 9 panggilan/menit dari batas resmi 10; Jupiter jarak ≥ 2,2 detik). Jika provider error/429, data lama tetap tampil (berlabel *stale*) lalu pulih sendiri.
5. Jika `/api/feed` mati, browser otomatis kembali ke cara lama (cadangan).

DexScreener **sengaja tetap dimatikan**: syarat API-nya melarang produk yang bersaing langsung dengan DexScreener dan melarang membuka API untuk pihak ketiga. Screener publik masuk kategori itu.

## A. Upload ke GitHub

```bash
cd memevanta            # folder hasil ekstrak ZIP
git init -b main
git add -A
git commit -m "MEMEVANTA V3.5"
git remote add origin https://github.com/USERNAME/memevanta.git
git push -u origin main
```

Jika repo lama sudah ada, cukup timpa isinya dengan folder ini lalu `git add -A && git commit -m "V3.5 Hub" && git push`. Cloudflare akan deploy otomatis. Lewat browser: pilih **isi** folder (bukan foldernya); `.github` dan `.gitignore` berawalan titik, buat manual lewat **Add file → Create new file** bila tidak terpilih.

## B. Deploy di Cloudflare

Jika project `memevanta` sudah ada, tidak perlu membuat ulang: push commit baru saja. Jika belum: **Workers & Pages → Create** → pilih repo.

| Setting | Nilai |
|---|---|
| Project name | `memevanta` (sama dengan `name` di `wrangler.jsonc`) |
| Production branch | `main` |
| Root directory | kosong (atau nama folder yang berisi `wrangler.jsonc`) |
| Build command | kosong |
| Deploy command | `npx wrangler deploy` |

Deploy pertama otomatis membuat Durable Object `Hub` (migrasi `v1` ada di `wrangler.jsonc`) dan cron tiap menit. Tidak perlu membuat database atau KV.

## C. Verifikasi (2 menit setelah deploy)

```bash
node tests/verify-deploy.mjs https://memevanta.SUBDOMAIN-ANDA.workers.dev
```

Atau buka `/api/health`: `hub.bound` harus `true`, `hub.cronAgeSec` kecil (< 90) setelah 1–2 menit, dan `hub.feeds` berisi `ageSec` per feed. Di dashboard, chip sumber akan menulis mis. *"live · server snapshot 12s old · 140 pools tracked"*.

## D. Sangat disarankan (gratis)

1. **Jupiter API key gratis** di https://portal.jup.ag → Worker → **Settings → Variables and Secrets** → tambah **Secret** bernama `JUPITER_API_KEY`. Batas naik dari 0,5 ke 1 req/detik dan lebih stabil.
2. **Pemantau GitHub**: di repo → Settings → Secrets and variables → Actions → tab **Variables** → buat `SITE_URL` = alamat situs Anda. Workflow `uptime.yml` memeriksa tiap 15 menit; jika data basi/Hub mati, GitHub mengirim email "workflow failed". (GitHub menghentikan workflow terjadwal jika repo tidak ada aktivitas 60 hari; commit kecil mengaktifkannya lagi.)
3. Aturan rate limiting Cloudflare di domain sendiri sebelum trafik besar.

## E. Batas gratis yang perlu diketahui

| Hal | Angka |
|---|---|
| Request Worker/hari (Free) | 100.000. Tiap tab terbuka 24 jam memakai ±2.900/hari (polling 30 dtk) → ±30 tab 24 jam atau banyak kunjungan singkat. File HTML statis tidak dihitung. |
| Cron | 1.440/hari dari 5 trigger yang diizinkan (memakai 1) |
| Durable Object (Free) | 100.000 request, 13.000 GB-detik, 100.000 baris tulis/hari; Hub memakai ±10–20 ribu baris/hari |
| GeckoTerminal | 10 panggilan/menit; Hub rata-rata 4–5, maksimum 9 |
| Jupiter | 0,5 req/dtk tanpa key, 1 req/dtk dengan key gratis |

Jika kuota 100.000 request/hari terlampaui, Cloudflare mengembalikan Error 1027 sampai 00:00 UTC. Solusi: paket Workers Paid ($5/bulan) atau domain sendiri dengan cache Cloudflare.

## F. Jika ada masalah

| Masalah | Solusi |
|---|---|
| `wrangler.jsonc` tidak ditemukan | Root directory salah; arahkan ke folder yang berisi `wrangler.jsonc`. |
| Error soal Durable Object / migrasi | Pastikan `wrangler.jsonc` terbaru ter-push (ada `durable_objects` dan `migrations`). Jangan ubah `tag: "v1"`. |
| `hub.bound` = false di `/api/health` | Commit lama yang ter-deploy; push ulang versi ini. |
| Tabel kosong tepat setelah deploy | Kunjungan pertama memicu pengisian (maks ±20 detik sekali saja). Muat ulang. |
| Chip "server snapshot stale" | Lihat `/api/health` → `hub.feeds`: `fails` dan `err` menunjukkan provider mana yang error. Pulih otomatis. |
| Chip Jupiter merah / 401 | Tambahkan secret `JUPITER_API_KEY` (gratis). |
| Error 1027 | Kuota harian terlampaui (bagian E). |

API key opsional lain (Helius, GoPlus) ditambahkan sebagai **Secret** di Worker → Settings → Variables and Secrets. Jangan pernah menaruhnya di file GitHub.
