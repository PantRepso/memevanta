// Fails fast when files were lost or nested wrongly during a GitHub upload.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
const root = path.resolve(new URL('..', import.meta.url).pathname);
const required = [
  'package.json', 'wrangler.jsonc', 'src/worker.js', 'schema.sql', 'dev.vars.example', '.gitignore',
  'public/index.html', 'public/_headers', 'wrangler.pages.jsonc', 'hub-worker/wrangler.jsonc', 'hub-worker/src/index.js', 'functions/api/tokens.js', 'src/hub.js', 'src/tracker.js', 'functions/api/ai.js', 'functions/api/tracker.js', 'tests/tracker.test.mjs', 'functions/api/feed.js', 'tests/hub.test.mjs',
  'functions/api/_middleware.js', 'functions/api/health.js', 'functions/api/provider.js',
  'functions/api/solana-rpc.js', 'functions/api/cases.js',
  'tests/smoke.mjs', 'tests/security-check.mjs', 'tests/check-html.mjs', 'tests/structure-check.mjs'
];
const missing = required.filter(f => !fs.existsSync(path.join(root, f)));
if (missing.length) throw new Error(`Missing files (lost during upload?): ${missing.join(', ')}`);

if (fs.existsSync(path.join(root, 'public/functions'))) throw new Error('functions/ must be at the repository root, not inside public/.');
for (const f of ['public/index.html', 'public/_headers']) if (!fs.statSync(path.join(root, f)).size) throw new Error(`${f} is empty.`);

if (fs.existsSync(path.join(root, 'public/_routes.json'))) throw new Error('public/_routes.json is Pages-only and would be published as a static asset; delete it.');
if (fs.existsSync(path.join(root, 'wrangler.toml'))) throw new Error('Remove wrangler.toml: it conflicts with wrangler.jsonc.');
const readCfg = f => JSON.parse(fs.readFileSync(path.join(root, f), 'utf8').split('\n').filter(l => !/^\s*\/\//.test(l)).join('\n'));
const nameOk = (c, f) => { if (!/^[a-z0-9-]+$/.test(c.name || '')) throw new Error(`${f} needs a valid name.`); if (!/^\d{4}-\d{2}-\d{2}$/.test(c.compatibility_date || '')) throw new Error(`${f} needs an explicit compatibility_date.`); };
const hubBinding = (c, f, pages) => { const b = c.durable_objects?.bindings?.find(x => x.name === 'HUB' && x.class_name === 'Hub'); if (!b) throw new Error(`${f} must bind the Hub Durable Object as HUB.`); if (pages && b.script_name !== 'memevanta-hub') throw new Error(`${f}: a Pages project can only bind a Durable Object that lives in another Worker (script_name "memevanta-hub").`); };
const sqliteMig = (c, f) => { if (!c.migrations?.some(m => m.new_sqlite_classes?.includes('Hub'))) throw new Error(`${f} needs a migration with new_sqlite_classes ["Hub"] (SQLite-backed DOs are the only kind on the Free plan).`); if (!c.triggers?.crons?.length) throw new Error(`${f} needs a cron trigger so the snapshot refreshes 24/7.`); };
const exportsHub = f => { if (!/export\s*\{\s*Hub\s*\}/.test(fs.readFileSync(path.join(root, f), 'utf8'))) throw new Error(`${f} must export the Hub class.`); };

// 1) Cloudflare Pages project (pages.dev): root wrangler.jsonc
const pagesCfg = readCfg('wrangler.pages.jsonc'); nameOk(pagesCfg, 'wrangler.pages.jsonc');
if (pagesCfg.pages_build_output_dir !== './public') throw new Error('wrangler.jsonc (Pages variant) needs pages_build_output_dir ./public.');
if (pagesCfg.main || pagesCfg.assets || pagesCfg.triggers || pagesCfg.migrations) throw new Error('Pages config must not contain Worker-only keys (main, assets, triggers, migrations); those belong to hub-worker/.');
hubBinding(pagesCfg, 'wrangler.pages.jsonc', true);
// 2) Hub Worker used with Pages
const hubCfg = readCfg('hub-worker/wrangler.jsonc'); nameOk(hubCfg, 'hub-worker/wrangler.jsonc');
if (hubCfg.name !== 'memevanta-hub' || hubCfg.main !== 'src/index.js') throw new Error('hub-worker must be named memevanta-hub with main src/index.js.');
hubBinding(hubCfg, 'hub-worker/wrangler.jsonc'); sqliteMig(hubCfg, 'hub-worker/wrangler.jsonc'); exportsHub('hub-worker/src/index.js');
// 3) Alternative all-in-one Worker
const wCfg = readCfg('wrangler.jsonc'); nameOk(wCfg, 'wrangler.jsonc');
if (wCfg.pages_build_output_dir) throw new Error('wrangler.jsonc is the DEFAULT Worker config and must not contain pages_build_output_dir (use wrangler.pages.jsonc).');
if (wCfg.main !== 'src/worker.js') throw new Error('wrangler.jsonc main must be src/worker.js.');
if (wCfg.assets?.directory !== './public' || !wCfg.assets?.run_worker_first?.includes('/api/*')) throw new Error('assets.directory must be ./public with run_worker_first including /api/*.');
hubBinding(wCfg, 'wrangler.jsonc'); sqliteMig(wCfg, 'wrangler.jsonc'); exportsHub('src/worker.js');

// Required files must not be swallowed by .gitignore (this once hid .dev.vars.example).
try {
  execFileSync('git', ['rev-parse', '--is-inside-work-tree'], { cwd: root, stdio: 'ignore' });
  for (const f of required) {
    let ignored = true;
    try { execFileSync('git', ['check-ignore', '-q', f], { cwd: root, stdio: 'ignore' }); } catch { ignored = false; }
    if (ignored) throw new Error(`${f} is matched by .gitignore and would never reach GitHub.`);
  }
} catch (e) { if (String(e.message).includes('.gitignore')) throw e; /* not a git checkout: skip */ }

console.log(`Repository structure check passed (${required.length} required files, Pages + Hub Worker + all-in-one configs valid).`);
