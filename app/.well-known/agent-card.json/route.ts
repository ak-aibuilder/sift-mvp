// A2A agent card. Public by design: discovery must work before auth.
import { buildAgentCard, publicBaseUrl } from '@/lib/agent-card';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export function GET(req: Request) {
  return Response.json(buildAgentCard(publicBaseUrl(req)), {
    headers: { 'cache-control': 'public, max-age=300' },
  });
}
