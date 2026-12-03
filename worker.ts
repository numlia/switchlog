import { makeStore } from './time-tracking/infrastructure/d1.ts';
import { makeHandler } from './time-tracking/interfaces/http.ts';
import { makeLog } from './time-tracking/usecases/log.ts';

export default {
  async fetch(request, env) {
    if (new URL(request.url).pathname.startsWith('/api/')) {
      return makeHandler(makeLog(makeStore(env.DB), Date.now), env.SWITCHLOG_VERIFIED_TRANSFER)(request);
    }
    const asset = await env.ASSETS.fetch(request);
    if (!asset.headers.get('Content-Type')?.startsWith('text/html')) return asset;
    const document = new Response(asset.body, asset);
    document.headers.append('Content-Security-Policy', "frame-ancestors 'none'");
    document.headers.set('X-Frame-Options', 'DENY');
    return document;
  },
} satisfies ExportedHandler<Env & { SWITCHLOG_VERIFIED_TRANSFER?: string }>;
