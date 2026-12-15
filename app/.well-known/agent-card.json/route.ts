// A2A agent card. Public by design: discovery must work before auth.
import { buildAgentCard, publicBaseUrl } from '@/lib/agent-card';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export function GET(req: Request) {
  const base = publicBaseUrl(req);
  if (!base) {
    console.error('PUBLIC_BASE_URL is missing or not an https URL; refusing to serve the agent card in production.');
    return Response.json(
      { error: 'Service misconfigured: PUBLIC_BASE_URL must be set to an https origin.' },
      { status: 503 }
    );
  }
  // Only a card built from configuration is safe to cache publicly; one built
  // from request headers (local dev) varies per request.
  return Response.json(buildAgentCard(base.url), {
    headers: { 'cache-control': base.configured ? 'public, max-age=300' : 'no-store' },
  });
}
