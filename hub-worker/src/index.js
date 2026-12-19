// Entry point of the Hub Worker used with Cloudflare Pages. No public routes: Pages reaches the Hub only through the
// Durable Object binding, and the cron below keeps the data fresh even when nobody has the site open.
export { Hub } from '../../src/hub.js';

export default {
  async fetch() {
    return new Response('MEMEVANTA hub worker. No public routes.', { status: 404, headers: { 'Cache-Control': 'no-store' } });
  },
  async scheduled(_event, env, ctx) {
    ctx.waitUntil(env.HUB.get(env.HUB.idFromName('main')).fetch('https://hub.internal/refresh').then(r => r.text()).catch(e => console.error('cron refresh failed', String(e?.message || e))));
  }
};
