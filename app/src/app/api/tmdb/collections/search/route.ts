/**
 * GET /api/tmdb/collections/search?q=<query>
 * Proxies TMDB /search/collection. Public — backs the public browse/discover UI.
 */

import { NextRequest, NextResponse } from 'next/server'
import { searchCollections } from '@/lib/media-server/tmdb'

export const dynamic = 'force-dynamic'

export async function GET(req: NextRequest) {
  const q = req.nextUrl.searchParams.get('q')?.trim() ?? ''
  if (!q) return NextResponse.json([])
  const results = await searchCollections(q)
  return NextResponse.json(results)
}
