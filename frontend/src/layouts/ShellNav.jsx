// The shell's navigation: the link list, the breadcrumb titles and the links themselves (split out of AppLayout.jsx).
import { NavLink } from 'react-router-dom'

import { useSession } from '../context/useSession.js'
import { cn } from '../lib/utils.js'
import { NAV_ITEMS, SETTINGS_ITEM } from './navItems.js'

/**
 * The links, for the sidebar (`mode="sidebar"`: icons only on the rail, labels from lg unless collapsed) and for the
 * drawer (`mode="drawer"`: always labelled). Every link has an aria-label, since a rail hides the text.
 */
export function NavLinks({ mode, collapsed, user, onNavigate }) {
  const { can } = useSession()
  const inDrawer = mode === 'drawer'
  const linkClass = ({ isActive }) =>
    cn(
      'flex items-center gap-3 rounded-md py-2 text-sm',
      inDrawer ? 'min-h-touch px-3' : 'min-h-10',
      inDrawer ? '' : collapsed ? 'justify-center px-0' : 'justify-center px-0 lg:justify-start lg:px-3',
      isActive ? 'bg-primary-50 font-medium text-primary' : 'text-secondary hover:bg-text/5',
    )
  const labelClass = inDrawer ? '' : cn('hidden', !collapsed && 'lg:inline')

  return (
    <>
      {/* The organisation's name, linking to its settings. One org per account, so it must not look like a switcher. */}
      {user?.org && (
        <NavLink
          to="/settings"
          onClick={onNavigate}
          className={cn(
            'mx-3 mb-3 min-h-touch items-center rounded-md px-3 py-1 text-xs text-muted hover:bg-text/5 md:min-h-8',
            inDrawer ? 'flex' : cn('hidden', !collapsed && 'lg:flex'),
          )}
        >
          <span className="truncate">{user.org.name}</span>
        </NavLink>
      )}

      <nav aria-label="Main" className="flex flex-1 flex-col gap-1 px-3">
        {[...NAV_ITEMS.filter((item) => !item.needs || can(...item.needs)), SETTINGS_ITEM].map((item) => (
          <NavLink
            key={item.to}
            to={item.to}
            end={item.end}
            aria-label={item.label}
            title={inDrawer ? undefined : item.label}
            onClick={onNavigate}
            className={(state) => cn(linkClass(state), item === SETTINGS_ITEM && 'mt-auto')}
          >
            <item.icon size={18} strokeWidth={1.75} />
            <span className={labelClass}>{item.label}</span>
          </NavLink>
        ))}
      </nav>
    </>
  )
}
