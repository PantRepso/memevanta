# Deploy MEMEVANTA di Cloudflare Pages (pages.dev) — V3.9

Pages tidak bisa menjalankan Durable Object maupun cron. Karena itu ada **dua project dari satu repo**:

| Project | Isi | Folder root | Nama |
|---|---|---|---|
| Worker Hub (jalan 24/7, cron tiap menit, AI) | `hub-worker/` | `hub-worker` | `memevanta-hub` |
| Pages (situs + `/api/*`) | `public/` + `functions/` | `/` (root) | `memevanta` |

**Urutan penting: Worker Hub dulu, baru Pages.**

## 1. Worker Hub
1. Dashboard Cloudflare → **Workers & Pages → Create → Import a repository** → pilih repo MEMEVANTA.
2. Nama: `memevanta-hub`. **Root directory: `hub-worker`**. Build command kosong. Deploy command: `npx wrangler deploy`.
3. Setelah sukses, buka Worker itu → **Settings**: pastikan ada *Trigger Events / Cron* `* * * * *`, binding `HUB` (Durable Object) dan `AI` (Workers AI).
4. Variabel/secret untuk Hub (mis. `JUPITER_API_KEY`, `AI_DAILY_MAX`, `DISABLE_AI`, `DISABLE_DEXSCREENER`) diisi **di Worker ini**, bukan di Pages.
   Alternatif lewat terminal: `cd hub-worker && npx wrangler deploy`.

## 2. Pages
1. Project Pages `memevanta` dari repo yang sama: Framework **None**, Build command **kosong**, Build output directory **`public`**.
2. Untuk Pages, **ganti isi `wrangler.jsonc` di root dengan isi `wrangler.pages.jsonc`** (Pages membaca `wrangler.jsonc`). File itu berisi `pages_build_output_dir` dan binding `HUB` → `memevanta-hub` / class `Hub`, jadi tidak perlu mengatur binding manual. (Dengan file config ini, binding dan variabel di dashboard Pages menjadi read-only.)
3. Push ke GitHub; tunggu deploy selesai.

## 3. Cek
Buka `https://<project>.pages.dev/api/health`. Harus ada `hub.bound: true`, `hub.cronAgeSec` kurang dari sekitar 90, `hub.ai.enabled: true`. Di situs, bar samping harus menulis **Server hub online** (bukan "Browser fallback mode"). Setelah 2-3 menit feed terisi. Catatan: `providers.jupiter` di `/api/health` membaca variabel Pages, bukan Hub; abaikan jika kunci Anda ada di Worker Hub.

## Jika error
| Gejala | Penyebab |
|---|---|
| Deploy Pages gagal: Durable Object namespace not found | Worker `memevanta-hub` belum ter-deploy atau namanya beda. |
| `hub.bound: false` / "Browser fallback mode" | Binding belum aktif: redeploy Pages setelah Hub ada. |
| `cronAgeSec` besar | Cron belum aktif di Worker Hub (cek Settings → Trigger Events). |
| AI Tracker: "AI is not enabled" | Binding `AI` hilang di `hub-worker/wrangler.jsonc`. |

Jalur default (disarankan): satu Worker saja, `npx wrangler deploy` memakai `wrangler.jsonc` apa adanya (alamat `*.workers.dev`).
