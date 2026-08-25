// Global top header bar — shows the app logo, search shortcut, theme toggle,
// and either a user account dropdown (signed in) or an inline "Log In" popover
// (signed out) in the same corner slot. Browsing/streaming is public; this is
// the only place an anonymous visitor is asked for credentials.
'use client'

import { useState, useRef, useEffect } from 'react'
import { useRouter } from 'next/navigation'
import Link from 'next/link'
import { Search, User, Settings, Keyboard, LogOut, Eye, EyeOff, Loader2, LogIn } from 'lucide-react'
import ThemeToggle from '@/components/ui/ThemeToggle'
import { useAuth } from '@/context/AuthContext'

interface HeaderProps {
  username?: string
  displayName?: string | null
}

export function Header({ username, displayName }: HeaderProps) {
  const [menuOpen, setMenuOpen] = useState(false)
  const menuRef = useRef<HTMLDivElement>(null)
  const { user, loading, logout } = useAuth()
  const shownName = displayName || username

  // Close the dropdown when the user clicks outside the menu ref boundary.
  // mousedown (not click) is used so it fires before the browser's focus event.
  useEffect(() => {
    function close(e: MouseEvent) {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setMenuOpen(false)
    }
    document.addEventListener('mousedown', close)
    return () => document.removeEventListener('mousedown', close)
  }, [])

  return (
    <header className="flex h-16 items-center justify-end border-b border-border bg-card px-6">
      {/* Right actions */}
      <div className="flex flex-shrink-0 items-center gap-2">
        <Link
          href="/search"
          className="rounded-md p-2 hover:bg-accent text-muted-foreground hover:text-foreground transition-colors"
        >
          <Search className="h-5 w-5" />
        </Link>

        <ThemeToggle />

        {/* Account corner: signed-in dropdown, signed-out "Log In" popover, or a
            neutral placeholder while AuthContext's first fetch is in flight. */}
        {loading ? (
          <div className="h-8 w-24 rounded-md border border-border" />
        ) : user ? (
          <div ref={menuRef} className="relative">
            <button
              onClick={() => setMenuOpen((o) => !o)}
              className="flex items-center gap-2 rounded-md border border-border px-3 py-1.5 text-sm hover:bg-accent transition-colors"
            >
              <User className="h-4 w-4 text-muted-foreground" />
              <span className="hidden sm:inline">{shownName ?? 'Guest'}</span>
            </button>

            {menuOpen && (
              <div className="absolute right-0 top-10 z-50 w-52 rounded-lg border border-border bg-card shadow-xl py-1">
                <div className="px-3 py-2 text-xs text-muted-foreground font-medium">
                  {shownName ?? 'Guest'}
                </div>
                <div className="border-t border-border my-1" />
                <Link
                  href="/settings/profile"
                  onClick={() => setMenuOpen(false)}
                  className="flex items-center gap-2 px-3 py-2 text-sm hover:bg-accent transition-colors"
                >
                  <Settings className="h-4 w-4" /> Settings
                </Link>
                <Link
                  href="/settings/shortcuts"
                  onClick={() => setMenuOpen(false)}
                  className="flex items-center gap-2 px-3 py-2 text-sm hover:bg-accent transition-colors"
                >
                  <Keyboard className="h-4 w-4" /> Keyboard Shortcuts
                </Link>
                <div className="border-t border-border my-1" />
                <button
                  onClick={() => {
                    setMenuOpen(false)
                    void logout()
                  }}
                  className="flex items-center gap-2 w-full px-3 py-2 text-sm text-destructive hover:bg-accent transition-colors"
                >
                  <LogOut className="h-4 w-4" /> Sign Out
                </button>
              </div>
            )}
          </div>
        ) : (
          <LoginWidget />
        )}
      </div>
    </header>
  )
}

// Inline sign-in control for the signed-out state. Same slot the account
// dropdown occupies once signed in — sign-in happens without leaving the page.
function LoginWidget() {
  const [open, setOpen] = useState(false)
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const wrapRef = useRef<HTMLDivElement>(null)
  const router = useRouter()
  const { refresh } = useAuth()

  useEffect(() => {
    function close(e: MouseEvent) {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', close)
    return () => document.removeEventListener('mousedown', close)
  }, [])

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    setLoading(true)
    setError('')

    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password }),
      })

      const data = await res.json() as { error?: string; requiresPasswordChange?: boolean }

      if (!res.ok) {
        // Same distinct-message handling as the old dedicated login page: the server's
        // own message is used for anything but a rate limit, so a suspended account and
        // an admin-network gate 403 stay distinguishable instead of collapsing into one.
        if (res.status === 429) setError('Too many attempts. Please wait before trying again.')
        else setError(data.error ?? 'Invalid username or password.')
        return
      }

      if (data.requiresPasswordChange) {
        router.push('/change-password')
        return
      }

      await refresh()
      setOpen(false)
      setUsername('')
      setPassword('')
    } catch {
      setError('An unexpected error occurred. Please try again.')
    } finally {
      setLoading(false)
    }
  }

  return (
    <div ref={wrapRef} className="relative">
      <button
        onClick={() => setOpen((o) => !o)}
        className="flex items-center gap-2 rounded-md border border-border px-3 py-1.5 text-sm hover:bg-accent transition-colors"
      >
        <LogIn className="h-4 w-4 text-muted-foreground" />
        <span>Log In</span>
      </button>

      {open && (
        <div className="absolute right-0 top-10 z-50 w-64 rounded-lg border border-border bg-card p-4 shadow-xl">
          <form onSubmit={handleSubmit} className="space-y-3">
            <div>
              <label htmlFor="corner-username" className="block text-xs font-medium text-foreground mb-1">
                Username
              </label>
              <input
                id="corner-username"
                type="text"
                autoComplete="username"
                autoFocus
                required
                value={username}
                onChange={e => setUsername(e.target.value)}
                className="w-full rounded-md border border-border bg-background px-3 py-1.5 text-sm text-foreground placeholder-muted-foreground focus:outline-none focus:ring-2 focus:ring-primary"
                placeholder="your_username"
              />
            </div>

            <div>
              <label htmlFor="corner-password" className="block text-xs font-medium text-foreground mb-1">
                Password
              </label>
              <div className="relative">
                <input
                  id="corner-password"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="current-password"
                  required
                  value={password}
                  onChange={e => setPassword(e.target.value)}
                  className="w-full rounded-md border border-border bg-background px-3 py-1.5 pr-9 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-primary"
                  placeholder="••••••••"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword(v => !v)}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                >
                  {showPassword ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                </button>
              </div>
            </div>

            {error && (
              <p className="text-xs text-red-400 rounded-md bg-red-400/10 px-2.5 py-1.5">{error}</p>
            )}

            <button
              type="submit"
              disabled={loading}
              className="w-full flex items-center justify-center gap-2 rounded-md bg-primary px-3 py-1.5 text-sm font-semibold text-primary-foreground hover:bg-primary/90 focus:outline-none focus:ring-2 focus:ring-primary focus:ring-offset-2 disabled:opacity-50 transition-colors"
            >
              {loading && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              {loading ? 'Signing in…' : 'Sign In'}
            </button>
          </form>
        </div>
      )}
    </div>
  )
}
