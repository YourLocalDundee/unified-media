/**
 * Next.js proxy — edge-layer request routing only.
 *
 * This is NOT a security boundary. Browsing/streaming pages are public; the
 * only routing job left here is bouncing an unauthenticated visitor who
 * lands on a party play link straight to the guest-join flow. Real auth
 * enforcement for anything that still requires an account (settings, admin,
 * requests, etc.) happens in requireAuth() / requireAdmin() inside each
 * Server Component and Route Handler (see src/lib/dal.ts).
 *
 * Why the split? The proxy runs in the Edge Runtime and cannot access
 * Node.js APIs (no SQLite, no crypto module beyond Web Crypto), so session
 * validation against the DB must happen server-side at the component level.
 */
import { NextResponse } from 'next/server'
import type { NextRequest } from 'next/server'

export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl

  // Always allow Next.js internals and static files
  if (
    pathname.startsWith('/_next') ||
    pathname.startsWith('/favicon') ||
    // Any path with a dot is treated as a static asset (e.g. .png, .js)
    pathname.includes('.')
  ) {
    return NextResponse.next()
  }

  // Cookie presence is a cheap heuristic — the token is validated in getSession()
  const hasSession = request.cookies.has('unified-session')

  // Unauthenticated visitor arriving via a party play URL → send to /join so they can set a
  // nickname and join as a guest instead of landing on a player with no party context.
  if (!hasSession && pathname.startsWith('/play/')) {
    const partyCode = request.nextUrl.searchParams.get('party')
    if (partyCode) {
      const joinUrl = new URL('/join', request.url)
      joinUrl.searchParams.set('code', partyCode)
      return NextResponse.redirect(joinUrl)
    }
  }

  return NextResponse.next()
}

export const config = {
  matcher: [
    '/((?!_next/static|_next/image|favicon.ico).*)',
  ],
}
