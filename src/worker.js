// Workers entry point. Reuses the Pages-Functions-style handlers in functions/api/*.
import { onRequest as middleware } from '../functions/api/_middleware.js';
import { onRequest as health } from '../functions/api/health.js';
import { onRequest as provider } from '../functions/api/provider.js';
import { onRequest as solanaRpc } from '../functions/api/solana-rpc.js';
import { onRequest as cases } from '../functions/api/cases.js';
import { onRequest as feed } from '../functions/api/feed.js';
import { onRequest as lookup } from '../functions/api/lookup.js';
import { onRequest as tracker } from '../functions/api/tracker.js';
import { onRequest as ai } from '../functions/api/ai.js';
import { onRequest as tokens } from '../functions/api/tokens.js';

export { Hub } from './hub.js';

const ROUTES = new Map([
  ['/api/health', health],
  ['/api/feed', feed],
  ['/api/lookup', lookup],
  ['/api/tracker', tracker],
  ['/api/ai', ai],
  ['/api/tokens', tokens],
  ['/api/provider', provider],
  ['/api/solana-rpc', solanaRpc],
  ['/api/cases', cases]
]);

export default {
  async fetch(request, env, ctx) {
    const { pathname } = new URL(request.url);
    if (!pathname.startsWith('/api/')) return env.ASSETS.fetch(request);

    const handler = ROUTES.get(pathname.replace(/\/+$/, '')) ||
      (async () => Response.json({ error: 'Not found.' }, { status: 404, headers: { 'Cache-Control': 'no-store' } }));
    const context = {
      request, env, params: {}, data: {},
      waitUntil: promise => ctx.waitUntil(promise),
      passThroughOnException: () => ctx.passThroughOnException()
    };
    return middleware({ ...context, next: () => handler(context) });
  },

  // Cron Trigger (every minute): refresh the shared discovery snapshot 24/7, even with no visitors.
  async scheduled(event, env, ctx) {
    if (!env.HUB) return;
    ctx.waitUntil((async () => {
      try { await env.HUB.get(env.HUB.idFromName('main')).fetch('https://hub.internal/refresh'); }
      catch (error) { console.error('hub refresh failed', String(error?.message || error)); }
    })());
  }
};
