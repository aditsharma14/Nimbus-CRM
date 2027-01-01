// Renders pages for everyone; gates by role only once a session exists.
// Pages are viewable without logging in — the backend still requires a
// valid session for every real read/write, so an unauthenticated visitor
// just sees empty/error states until they log in (see AppLayout's guest banner).
import { Navigate, Outlet, useLocation } from 'react-router-dom'

import { useSession } from '../context/useSession.js'
import { demoUi } from '../lib/demo.js'
import { Loader } from './ui/Loader.jsx'

/** @param {{ roles?: string[] }} props Omit roles to admit every signed-in role (and guests). */
export default function ProtectedRoute({ roles }) {
  const { isBootstrapping, isAuthenticated, role } = useSession()
  const { pathname } = useLocation()

  if (isBootstrapping) {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <Loader className="h-6 w-6" />
      </div>
    )
  }

  // The demo's root has nothing to show a guest, so it opens on the sign-in page. Only the demo registers SignIn.
  if (demoUi().SignIn && !isAuthenticated && pathname === '/') return <Navigate to="/login" replace />

  if (roles && isAuthenticated && !roles.includes(role)) {
    return (
      <div className="flex min-h-screen items-center justify-center text-sm text-muted">
        You don&apos;t have permission to view this page.
      </div>
    )
  }

  return <Outlet />
}
