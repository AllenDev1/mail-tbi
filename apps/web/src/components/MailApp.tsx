import { useCallback, useEffect, useRef, useState } from 'react'
import type { Mailbox, Me, SendResult } from '@tbi/jmap'
import { href, mail, navigate, useRoute } from '../lib'
import { Icon, type IconName } from './Icons'
import { MessageList } from './MessageList'
import { Reader } from './Reader'
import { Compose, type ComposeInit } from './Compose'
import { Admin } from './Admin'
import { Account } from './Account'
import { Undelivered } from './Undelivered'
import { ActionToast } from './ActionToast'
import type { ActionNotice } from '../undo'
import { setThemePref, useTheme, type ThemePref } from '../theme'

const ROLE_ORDER = ['inbox', 'starred', 'sent', 'drafts', 'archive', 'junk', 'trash']
const ROLE_ICON: Record<string, IconName> = {
  inbox: 'inbox', starred: 'star', sent: 'send', drafts: 'draft', archive: 'archive', junk: 'spam', trash: 'trash',
}
const ROLE_LABEL: Record<string, string> = {
  inbox: 'Inbox', starred: 'Starred', sent: 'Sent', drafts: 'Drafts', archive: 'Archive', junk: 'Spam', trash: 'Trash',
}

// Cycles System → Light → Dark. The icon shows the current choice.
const THEME_NEXT: Record<ThemePref, ThemePref> = { system: 'light', light: 'dark', dark: 'system' }
const THEME_ICON: Record<ThemePref, IconName> = { system: 'monitor', light: 'sun', dark: 'moon' }
const THEME_LABEL: Record<ThemePref, string> = { system: 'Same as system', light: 'Light', dark: 'Dark' }

function ThemeButton() {
  const { pref, dark } = useTheme()
  const now = pref === 'system' ? `Same as system (${dark ? 'dark' : 'light'})` : THEME_LABEL[pref]
  const next = THEME_LABEL[THEME_NEXT[pref]].toLowerCase()
  return (
    <button className="icon-btn" data-testid="theme" title={`Theme: ${now}. Click for ${next}.`}
      aria-label={`Theme: ${now}. Switch to ${next}.`} onClick={() => setThemePref(THEME_NEXT[pref])}>
      <Icon name={THEME_ICON[pref]} />
    </button>
  )
}

export interface View {
  key: string // route segment
  label: string
  mailbox?: Mailbox
  filter?: Record<string, unknown>
}

export function MailApp({ me, onSignOut, onMeChanged, onSignedOutEverywhere }: {
  me: Me
  onSignOut: () => void
  onMeChanged: () => void
  onSignedOutEverywhere: () => void
}) {
  const route = useRoute()
  const [mailboxes, setMailboxes] = useState<Mailbox[]>([])
  const [tick, setTick] = useState(0) // bumps on every server push
  const [compose, setCompose] = useState<ComposeInit | null>(null)
  const [search, setSearch] = useState(route.view === 'search' ? route.query : '')
  const searchRef = useRef<HTMLInputElement>(null)
  // Recipients the server refused right away (unknown address, rejected by the other side).
  const [undelivered, setUndelivered] = useState<SendResult['failed']>([])
  // The note after moving mail ("Conversation moved to Trash · Undo"). A new one replaces the old.
  const [notice, setNotice] = useState<(ActionNotice & { n: number }) | null>(null)
  const notify = useCallback((n: ActionNotice) => setNotice({ ...n, n: Date.now() }), [])
  const closeNotice = useCallback(() => setNotice(null), [])
  const afterUndo = useCallback(() => setTick((t) => t + 1), [])

  const reloadMailboxes = useCallback(() => {
    mail.mailboxes(true).then(setMailboxes).catch(() => {})
  }, [])

  useEffect(reloadMailboxes, [reloadMailboxes, tick])

  // Real-time updates over JMAP push (Server-Sent Events), debounced.
  useEffect(() => {
    let es: EventSource | undefined
    let timer: number | undefined
    let closed = false
    mail.eventSourceUrl().then((url) => {
      if (closed) return
      es = new EventSource(url, { withCredentials: true })
      es.addEventListener('state', () => {
        window.clearTimeout(timer)
        timer = window.setTimeout(() => setTick((t) => t + 1), 400)
      })
    }).catch(() => {})
    return () => {
      closed = true
      es?.close()
      window.clearTimeout(timer)
    }
  }, [])

  // Gmail-style shortcuts: c = compose, / = search.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement
      if (t.closest('input, textarea, select, [contenteditable], dialog') || e.metaKey || e.ctrlKey || e.altKey) return
      if (e.key === 'c') { e.preventDefault(); setCompose({}) }
      if (e.key === '/') { e.preventDefault(); searchRef.current?.focus() }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const roleBoxes = new Map(mailboxes.filter((m) => m.role).map((m) => [m.role as string, m]))
  const custom = mailboxes.filter((m) => !m.role)

  const views: View[] = [
    ...ROLE_ORDER.flatMap((r): View[] => {
      if (r === 'starred') return [{ key: 'starred', label: 'Starred', filter: { hasKeyword: '$flagged' } }]
      const m = roleBoxes.get(r)
      if (m) return [{ key: r, label: ROLE_LABEL[r], mailbox: m }]
      return r === 'archive' ? [{ key: 'archive', label: 'Archive' }] : []
    }),
    ...custom.map((m) => ({ key: m.id, label: m.name, mailbox: m })),
  ]

  let current: View | undefined
  if (route.view === 'mail') current = views.find((v) => v.key === route.mailbox) ?? views[0]
  if (route.view === 'search') current = { key: 'search', label: `Search: ${route.query}` }
  const threadId = route.view === 'mail' || route.view === 'search' ? route.thread : undefined

  return (
    <div className="app">
      <header className="topbar">
        <a className="brand" href={href({ view: 'mail', mailbox: 'inbox' })}>
          <img src="/logo-mark.webp" alt="" width={26} height={31} />
          <span><b>The Brilliant Ideas</b> Mail</span>
        </a>
        <form className="search" role="search" onSubmit={(e) => {
          e.preventDefault()
          if (search.trim()) navigate({ view: 'search', query: search.trim() })
        }}>
          <Icon name="search" />
          <input ref={searchRef} value={search} onChange={(e) => setSearch(e.target.value)}
            placeholder="Search mail" aria-label="Search mail" />
        </form>
        <div className="me">
          <a className="me-link" href={href({ view: 'account' })} title="Account security">
            <span className="avatar">{(me.displayName || me.login)[0].toUpperCase()}</span>
            <div className="me-text"><b>{me.displayName || me.login}</b><small>{me.login}</small></div>
          </a>
          <ThemeButton />
          <button className="icon-btn" title="Sign out" onClick={onSignOut}><Icon name="logout" /></button>
        </div>
      </header>

      <nav className="sidebar" aria-label="Mailboxes">
        <button className="btn compose-btn" onClick={() => setCompose({})}>
          <Icon name="pencil" /> Compose
        </button>
        <ul>
          {views.map((v) => {
            const unread = v.mailbox && v.mailbox.role !== 'sent' && v.mailbox.role !== 'trash' ? v.mailbox.unreadThreads : 0
            const active = route.view === 'mail' && current?.key === v.key
            return (
              <li key={v.key}>
                <a className={active ? 'active' : ''} href={href({ view: 'mail', mailbox: v.key })}>
                  <Icon name={ROLE_ICON[v.key] ?? 'folder'} />
                  <span>{v.label}</span>
                  {unread > 0 && <em>{unread}</em>}
                </a>
              </li>
            )
          })}
        </ul>
        {me.isAdmin && (
          <a className={`admin-link ${route.view === 'admin' ? 'active' : ''}`} href={href({ view: 'admin', tab: 'users' })}>
            <Icon name="settings" /> <span>Admin console</span>
          </a>
        )}
      </nav>

      <main className="content">
        {route.view === 'account' ? (
          <Account tab={route.tab} me={me} onChanged={onMeChanged} onSignedOutEverywhere={onSignedOutEverywhere} />
        ) : route.view === 'admin' && me.isAdmin ? (
          <Admin tab={route.tab} me={me} />
        ) : threadId ? (
          <Reader
            key={threadId}
            threadId={threadId}
            me={me}
            tick={tick}
            onBack={() => navigate(route.view === 'search' ? { view: 'search', query: route.query } : { view: 'mail', mailbox: current?.key ?? 'inbox' })}
            onCompose={setCompose}
            onSearch={(q) => { setSearch(q); navigate({ view: 'search', query: q }) }}
            notify={notify}
            currentMailbox={current?.mailbox}
          />
        ) : current ? (
          <MessageList
            key={current.key + '|' + (route.view === 'search' ? route.query : '')}
            view={current}
            query={route.view === 'search' ? route.query : undefined}
            tick={tick}
            onChanged={reloadMailboxes}
            notify={notify}
            openThread={(t) => navigate(route.view === 'search' ? { view: 'search', query: route.query, thread: t } : { view: 'mail', mailbox: current!.key, thread: t })}
          />
        ) : null}
      </main>

      {compose && <Compose init={compose} me={me} onClose={() => setCompose(null)} onSent={(r) => {
        reloadMailboxes()
        setUndelivered(r.failed)
      }} />}

      {notice && <ActionToast key={notice.n} notice={notice} onUndone={afterUndo} onClose={closeNotice} />}
      {undelivered.length > 0 && <Undelivered failed={undelivered} isAdmin={me.isAdmin} onDismiss={() => setUndelivered([])} />}
    </div>
  )
}
