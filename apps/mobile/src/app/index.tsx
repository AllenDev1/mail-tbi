import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ActivityIndicator, FlatList, Image, Platform, Pressable, RefreshControl, StyleSheet, Text, TextInput, View,
} from 'react-native'
import { Link, Stack, useRouter } from 'expo-router'
import type { SearchBarCommands } from 'react-native-screens'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import * as Haptics from 'expo-haptics'
import { displayName, type EmailSummary, type Mailbox } from '@tbi/jmap'
import { mail } from '../lib/api'
import { threadActions } from '../lib/actions'
import { errorText } from '../lib/errors'
import { useSession } from '../lib/session'
import { dark, useThemedStyles, type Colors } from '../lib/theme'
import { ActionSheet, type SheetOption } from '../components/ActionSheet'
import { Icon, type IconName } from '../components/Icon'
import { MessageRow, type SwipeAction } from '../components/MessageRow'
import { Avatar, Button, EmptyState, Notice, SNACK_SPACE } from '../components/ui'
import { Glass, hasGlass } from '../components/Glass'
import { useSidebar, type SidebarItem } from '../components/Sidebar'
import { alert } from '../components/Dialog'

const PAGE = 40
const IOS = Platform.OS === 'ios'

// Fixed swipe colours: white text on each passes 4.5:1 in both appearances.
const SWIPE = { archive: '#2e5eaa', trash: '#b3263e', spam: '#a8480f', inbox: '#2e7d4f' }

const ROLE_ORDER = ['inbox', 'starred', 'sent', 'drafts', 'archive', 'junk', 'trash']
const ROLE_LABEL: Record<string, string> = {
  inbox: 'Inbox', starred: 'Starred', sent: 'Sent', drafts: 'Drafts', archive: 'Archive', junk: 'Spam', trash: 'Trash',
}
const ROLE_ICON: Record<string, IconName> = {
  inbox: 'inbox', starred: 'star', sent: 'send', drafts: 'draft', archive: 'archive', junk: 'spam', trash: 'trash',
}
const EMPTY: Record<string, string> = {
  inbox: 'You’re all caught up.', starred: 'Star a message to find it here quickly.', sent: 'Messages you send appear here.',
  drafts: 'No drafts.', archive: 'Archived conversations appear here.', junk: 'No spam. Nice.', trash: 'Trash is empty.',
}

/** Unread count shown for a mailbox: none for Sent, Drafts and Trash, as on the web. */
function unreadIn(v: { mailbox?: Mailbox }) {
  const r = v.mailbox?.role
  return v.mailbox && r !== 'sent' && r !== 'trash' && r !== 'drafts' ? v.mailbox.unreadThreads : 0
}

interface MailView {
  key: string
  label: string
  icon: IconName
  mailbox?: Mailbox
  filter?: Record<string, unknown>
}

export default function InboxScreen() {
  const { c, s } = useThemedStyles(makeStyles)
  const router = useRouter()
  const insets = useSafeAreaInsets()
  const { me, tick, refresh, prepareCompose, perform, hidden, snack, notify } = useSession()

  const [mailboxes, setMailboxes] = useState<Mailbox[]>([])
  const [viewKey, setViewKey] = useState('inbox')
  const sidebar = useSidebar()
  const [searchText, setSearchText] = useState('')
  const searchBar = useRef<SearchBarCommands>(null)
  const [query, setQuery] = useState('') // applied on submit, not on every keystroke
  const [emails, setEmails] = useState<EmailSummary[]>([])
  const [total, setTotal] = useState(0)
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState('')
  const [sheet, setSheet] = useState<{ email: EmailSummary; options: SheetOption[] } | null>(null)
  const listRef = useRef<FlatList<EmailSummary>>(null)
  const loaded = useRef(0) // how many rows are on screen, so a refresh keeps them
  const request = useRef(0) // drops answers to requests that a newer one replaced

  useEffect(() => {
    mail.mailboxes(true).then(setMailboxes).catch(() => {})
  }, [tick])

  const views = useMemo<MailView[]>(() => {
    const byRole = new Map(mailboxes.filter((m) => m.role).map((m) => [m.role as string, m]))
    return [
      ...ROLE_ORDER.flatMap((r): MailView[] => {
        if (r === 'starred') return [{ key: r, label: ROLE_LABEL[r], icon: ROLE_ICON[r], filter: { hasKeyword: '$flagged' } }]
        const m = byRole.get(r)
        if (m) return [{ key: r, label: ROLE_LABEL[r], icon: ROLE_ICON[r], mailbox: m }]
        return r === 'archive' || r === 'inbox' ? [{ key: r, label: ROLE_LABEL[r], icon: ROLE_ICON[r] }] : []
      }),
      ...mailboxes.filter((m) => !m.role).map((m) => ({ key: m.id, label: m.name, icon: 'folder' as IconName, mailbox: m })),
    ]
  }, [mailboxes])

  const view = views.find((v) => v.key === viewKey) ?? views[0]
  const searching = !!query
  const role = searching ? undefined : view.mailbox?.role ?? view.key
  const outgoing = role === 'sent' || role === 'drafts'

  // Depend on plain values, never on mailbox objects: they are new on every refresh.
  const mailboxId = searching ? undefined : view.mailbox?.id
  const filterKey = searching || !view.filter ? '' : JSON.stringify(view.filter)
  const viewReady = searching || !!mailboxId || !!filterKey || (mailboxes.length > 0 && !view.mailbox)

  // A view with no mailbox yet (Archive before first use) is simply empty.
  const hasSource = !!mailboxId || !!filterKey || !!query

  const load = useCallback(async (mode: 'reset' | 'refresh' | 'more') => {
    if (!viewReady || !hasSource) return
    const id = ++request.current
    try {
      const filter = filterKey ? (JSON.parse(filterKey) as Record<string, unknown>) : undefined
      const position = mode === 'more' ? loaded.current : 0
      const limit = mode === 'refresh' ? Math.max(PAGE, loaded.current) : PAGE
      const r = await mail.query({ mailboxId, filter, text: query || undefined, position, limit })
      if (id !== request.current) return
      setEmails((prev) => (mode === 'more' ? [...prev, ...r.emails.filter((e) => !prev.some((p) => p.id === e.id))] : r.emails))
      setTotal(r.total)
      setError('')
    } catch (e) {
      if (id === request.current) setError(errorText(e))
    } finally {
      if (id === request.current) setLoading(false)
    }
  }, [viewReady, hasSource, mailboxId, filterKey, query])

  useEffect(() => { loaded.current = emails.length }, [emails])

  // A new view or search starts from the top: clear the old list while rendering,
  // so it never shows under the new title, then fetch.
  const listKey = `${viewReady}|${mailboxId}|${filterKey}|${query}`
  const [shownKey, setShownKey] = useState(listKey)
  if (shownKey !== listKey) {
    setShownKey(listKey)
    setEmails([])
    setTotal(0)
    setError('')
    setLoading(!viewReady || hasSource)
  }
  useEffect(() => {
    listRef.current?.scrollToOffset({ offset: 0, animated: false })
    void load('reset')
  }, [load])

  // Periodic and foreground refreshes keep what is loaded.
  const firstTick = useRef(tick)
  useEffect(() => {
    if (tick !== firstTick.current) void load('refresh')
  }, [tick]) // eslint-disable-line react-hooks/exhaustive-deps

  async function pullToRefresh() {
    setRefreshing(true)
    refresh() // mailboxes and unread counts too
    await load('refresh')
    setRefreshing(false)
  }

  async function loadMore() {
    if (loadingMore || loading || emails.length >= total) return
    setLoadingMore(true)
    await load('more')
    setLoadingMore(false)
  }

  function runSearch() {
    const q = searchText.trim()
    if (q !== query) setQuery(q)
  }

  function clearSearch() {
    setSearchText('')
    setQuery('')
    searchBar.current?.clearText()
  }

  function chooseView(key: string) {
    Haptics.selectionAsync().catch(() => {})
    clearSearch()
    setViewKey(key)
  }

  // ------------------------------------------------------------ actions

  const swipeStart = useCallback((e: EmailSummary): SwipeAction | undefined => {
    const t = [e.threadId]
    if (role === 'junk') return { label: 'Not spam', icon: 'inbox', color: SWIPE.inbox, run: () => perform('Moved to Inbox', t, () => threadActions.notSpam(t)) }
    if (role === 'archive' && view.mailbox) {
      const from = view.mailbox
      return { label: 'Inbox', icon: 'inbox', color: SWIPE.inbox, run: () => perform('Moved to Inbox', t, () => threadActions.moveToInbox(t, from)) }
    }
    if (role === 'trash' || role === 'sent' || role === 'drafts') return undefined
    const from = searching ? undefined : view.mailbox
    return { label: 'Archive', icon: 'archive', color: SWIPE.archive, run: () => perform('Archived', t, () => threadActions.archive(t, from)) }
  }, [role, searching, view.mailbox, perform])

  const swipeEnd = useCallback((e: EmailSummary): SwipeAction => {
    const t = [e.threadId]
    if (role === 'trash') {
      return {
        label: 'Delete', icon: 'trash', color: SWIPE.trash,
        run: () => new Promise<boolean>((resolve) => alert('Delete forever?', 'This conversation cannot be recovered.', [
          { text: 'Cancel', style: 'cancel', onPress: () => resolve(false) },
          { text: 'Delete', style: 'destructive', onPress: () => { perform('Deleted forever', t, () => threadActions.destroy(t)); resolve(true) } },
        ], { cancelable: true, onDismiss: () => resolve(false) })),
      }
    }
    return { label: 'Delete', icon: 'trash', color: SWIPE.trash, run: () => perform('Moved to Trash', t, () => threadActions.trash(t)) }
  }, [role, perform])

  const toggleStar = useCallback(async (e: EmailSummary) => {
    const flagged = !e.keywords.$flagged
    Haptics.selectionAsync().catch(() => {})
    // Show it at once; put it back if the server says no.
    const patch = (on: boolean) => setEmails((list) => list.map((x) => (x.id === e.id ? { ...x, keywords: { ...x.keywords, $flagged: on } } : x)))
    patch(flagged)
    try {
      await mail.setFlagged([e.id], flagged)
      if (!flagged && role === 'starred') refresh()
    } catch (err) {
      patch(!flagged)
      notify(errorText(err), true)
    }
  }, [role, refresh, notify])

  const setSeen = useCallback(async (e: EmailSummary, seen: boolean) => {
    setEmails((list) => list.map((x) => (x.threadId === e.threadId ? { ...x, keywords: { ...x.keywords, $seen: seen } } : x)))
    try {
      await threadActions.setSeen([e.threadId], seen)
      refresh()
    } catch (err) {
      notify(errorText(err), true)
      refresh()
    }
  }, [refresh, notify])

  const openMenu = useCallback((e: EmailSummary) => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {})
    const unread = !e.keywords.$seen
    const startAction = swipeStart(e)
    const endAction = swipeEnd(e)
    const t = [e.threadId]
    const options: SheetOption[] = [
      { label: unread ? 'Mark as read' : 'Mark as unread', icon: unread ? 'mailOpen' : 'mail', onPress: () => setSeen(e, unread) },
      { label: e.keywords.$flagged ? 'Unstar' : 'Star', icon: 'star', onPress: () => toggleStar(e) },
      ...(startAction ? [{ label: startAction.label === 'Inbox' ? 'Move to Inbox' : startAction.label, icon: startAction.icon, onPress: () => { void startAction.run() } }] : []),
      ...(role !== 'junk' && role !== 'sent' && role !== 'drafts' && role !== 'trash'
        ? [{ label: 'Report spam', icon: 'spam' as IconName, onPress: () => perform('Reported as spam', t, () => threadActions.reportSpam(t)) }] : []),
      { label: role === 'trash' ? 'Delete forever' : 'Delete', icon: 'trash', danger: true, onPress: () => { void endAction.run() } },
    ]
    setSheet({ email: e, options })
  }, [swipeStart, swipeEnd, setSeen, toggleStar, role, perform])

  const openThread = useCallback((e: EmailSummary) => {
    if (!e.keywords.$seen) {
      // The reader marks it read; show that straight away on return.
      setEmails((list) => list.map((x) => (x.threadId === e.threadId ? { ...x, keywords: { ...x.keywords, $seen: true } } : x)))
    }
    router.push({ pathname: '/thread/[id]', params: { id: e.threadId, box: searching ? '' : view.mailbox?.id ?? '' } })
  }, [router, searching, view.mailbox])

  const visible = useMemo(() => emails.filter((e) => !hidden.has(e.threadId)), [emails, hidden])
  const unreadCount = !searching && view.mailbox && role !== 'sent' && role !== 'trash' && role !== 'drafts' ? view.mailbox.unreadThreads : 0

  // --------------------------------------------------------------- render

  // The sidebar (behind the app, see SidebarHost) lists the mailboxes; keep it in step with this screen.
  const sidebarItems = useMemo<SidebarItem[]>(() => views.map((v) => ({
    key: v.key, label: v.label, icon: v.icon, unread: unreadIn(v), active: !searching && v.key === view.key,
  })), [views, searching, view.key])
  const { setContent: setSidebarContent } = sidebar
  useEffect(() => {
    setSidebarContent({ items: sidebarItems, onSelect: chooseView })
  })
  useEffect(() => () => setSidebarContent(null), [setSidebarContent])

  const header = (
    <View style={s.listHead}>
      {searching ? (
        <View style={s.titleRow}>
          <Text style={s.title} numberOfLines={1} accessibilityRole="header">Results</Text>
          <Text style={s.count}>{total === 1 ? '1 conversation' : `${total} conversations`}</Text>
        </View>
      ) : (
        <View style={s.titleRow}>
          <Text style={s.title} numberOfLines={1} accessibilityRole="header">{view.label}</Text>
          {unreadCount > 0 && <Text style={s.count}>{unreadCount} unread</Text>}
        </View>
      )}
      {!!error && (
        <View style={{ paddingHorizontal: 16, paddingBottom: 8, gap: 8 }}>
          <Notice kind="error">{error}</Notice>
          <Button small title="Try again" onPress={() => { setLoading(true); void load('reset') }} style={{ alignSelf: 'flex-start' }} />
        </View>
      )}
    </View>
  )

  // White on the glass, which is tinted a deeper coral so white reads; navy on the solid coral button.
  const fabInk = hasGlass ? c.white : c.onCoral
  const fabContent = (
    <>
      <Icon name="pencil" size={20} color={fabInk} strokeWidth={2} />
      <Text style={[s.fabText, { color: fabInk }]}>Compose</Text>
    </>
  )

  return (
    <View style={s.fill}>
      {/* iOS: a native header, so its Liquid Glass buttons morph into the next screen's when you open a message,
          the account page or the composer. Android keeps the drawn top bar. */}
      {IOS && (
        <>
          <Stack.Screen options={{
            // Solid, not see-through: Expo Router makes a header with a search bar see-through by default,
            // which puts the list under it and hides the mailbox title.
            headerTransparent: false,
            headerTitle: () => <Image source={require('../../assets/logo-mark.png')} style={s.logo} resizeMode="contain" accessibilityLabel="TBI Mail" /> }} />
          <Stack.SearchBar ref={searchBar} placeholder="Search mail" placement="integratedButton" allowToolbarIntegration={false}
            autoCapitalize="none" textColor={c.ink} tintColor={c.link}
            onChangeText={(e) => setSearchText(e.nativeEvent.text)}
            onSearchButtonPress={(e) => setQuery(e.nativeEvent.text.trim())}
            onCancelButtonPress={clearSearch} />
          <Stack.Toolbar placement="left">
            <Stack.Toolbar.Button icon="line.3.horizontal" onPress={sidebar.open} accessibilityLabel="Mailboxes" />
          </Stack.Toolbar>
          <Stack.Toolbar placement="right">
            <Stack.Toolbar.Button icon="person.crop.circle" onPress={() => router.push('/account')} accessibilityLabel="Account and settings" />
          </Stack.Toolbar>
        </>
      )}
      {!IOS && <View style={[s.top, { paddingTop: insets.top + 6 }]}>
        <View style={s.bar}>
          <Pressable onPress={sidebar.open} hitSlop={6} accessibilityRole="button" accessibilityLabel="Mailboxes" testID="menu">
            <Glass style={s.avatarRing} interactive>
              <Icon name="menu" size={22} color={c.ink} strokeWidth={2} />
            </Glass>
          </Pressable>
          <Glass style={s.search}>
            <Icon name="search" size={18} color={c.muted} />
            <TextInput placeholderTextColor={c.muted} style={s.searchInput} placeholder="Search mail" value={searchText}
              onChangeText={setSearchText} returnKeyType="search" onSubmitEditing={runSearch} autoCorrect={false}
              autoCapitalize="none" accessibilityLabel="Search mail" testID="search" />
            {(!!searchText || searching) && (
              <Pressable onPress={clearSearch} hitSlop={10} accessibilityRole="button" accessibilityLabel="Clear search">
                <Icon name="close" size={18} color={c.muted} />
              </Pressable>
            )}
          </Glass>
          <Pressable onPress={() => router.push('/account')} hitSlop={6} accessibilityRole="button" accessibilityLabel="Account and settings" testID="account">
            <Glass style={s.avatarRing} interactive>
              <Avatar name={me.displayName || me.login} seed={me.login} size={34} />
            </Glass>
          </Pressable>
        </View>
      </View>}

      <FlatList
        ref={listRef}
        data={visible}
        keyExtractor={(e) => e.id}
        ListHeaderComponent={header}
        renderItem={({ item }) => (
          <MessageRow email={item} outgoing={outgoing} onOpen={openThread} onLongPress={openMenu} onStar={toggleStar}
            start={swipeStart(item)} end={swipeEnd(item)} />
        )}
        ItemSeparatorComponent={() => <View style={s.sep} />}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={pullToRefresh} tintColor={c.muted} colors={[c.coral]} />}
        onEndReached={loadMore}
        onEndReachedThreshold={0.6}
        ListEmptyComponent={loading ? <ActivityIndicator style={{ marginTop: 80 }} color={c.coral} /> : error ? undefined : (
          searching
            ? <EmptyState icon="search" title="No results" body={`Nothing matches “${query}”.`} />
            : <EmptyState icon={view.icon} title={view.key === 'inbox' ? 'Inbox zero' : `Nothing in ${view.label}`} body={EMPTY[view.key] ?? 'No conversations here.'} />
        )}
        ListFooterComponent={loadingMore ? <ActivityIndicator style={{ margin: 24 }} color={c.coral} /> : visible.length > 0 && emails.length >= total
          ? <Text style={s.end}>{total > PAGE ? `All ${total} conversations` : ' '}</Text> : undefined}
        contentContainerStyle={{ paddingBottom: insets.bottom + 96, flexGrow: 1 }}
        keyboardDismissMode="on-drag"
        keyboardShouldPersistTaps="handled"
        removeClippedSubviews
      />

      {/* On iOS 18+ the composer zooms out of this button and back into it when closed. */}
      <View style={[s.fabWrap, { bottom: insets.bottom + 20 + (snack ? SNACK_SPACE : 0) }]}>
        <Link href="/compose" asChild onPress={() => prepareCompose()}>
          <Link.AppleZoom>
            <Pressable style={hasGlass ? s.fabHit : s.fab}
              accessibilityRole="button" accessibilityLabel="Compose" testID="compose">
              {/* iOS 26: Liquid Glass tinted a deeper coral, see-through enough to show the list
                  under it and dark enough for the white label. Elsewhere the solid coral button. */}
              {hasGlass ? (
                <Glass style={s.fabGlass} tint={c === dark ? FAB_TINT.dark : FAB_TINT.light} interactive>{fabContent}</Glass>
              ) : fabContent}
            </Pressable>
          </Link.AppleZoom>
        </Link>
      </View>

      <ActionSheet options={sheet?.options ?? null} onClose={() => setSheet(null)}
        title={sheet ? sheet.email.subject || '(no subject)' : undefined}
        subtitle={sheet ? displayName((outgoing ? sheet.email.to : sheet.email.from)?.[0]) : undefined} />
    </View>
  )
}

// The logo coral darkened until the white label passes 4.5:1 on the glass. Light mode tints
// more, as the white list under the glass lightens it.
const FAB_TINT = { dark: '#c94f36cc', light: '#b8432ef0' }

const makeStyles = (c: Colors) => StyleSheet.create({
  fill: { flex: 1, backgroundColor: c.surface },
  top: { backgroundColor: c.surface },
  bar: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 14, paddingBottom: 8 },
  logo: { width: 26, height: 31 },
  search: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 8, borderRadius: 999, paddingHorizontal: 14, height: 44 },
  avatarRing: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center' },
  searchInput: { flex: 1, color: c.ink, fontSize: 16, paddingVertical: 0 },
  listHead: { backgroundColor: c.surface },
  titleRow: { flexDirection: 'row', alignItems: 'baseline', gap: 10, paddingHorizontal: 16, paddingTop: 14, paddingBottom: 8 },
  title: { fontSize: 24, fontWeight: '800', color: c.ink, letterSpacing: -0.3, flexShrink: 1 },
  count: { fontSize: 14, color: c.muted, fontWeight: '600' },
  sep: { height: StyleSheet.hairlineWidth, backgroundColor: c.line, marginLeft: 80 },
  end: { textAlign: 'center', color: c.muted, fontSize: 13, padding: 20 },
  fabWrap: { position: 'absolute', right: 18 },
  fab: {
    flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: c.coral, borderRadius: 18,
    paddingHorizontal: 20, height: 56, elevation: 4, shadowColor: '#000', shadowOpacity: 0.22, shadowRadius: 10, shadowOffset: { width: 0, height: 4 },
  },
  fabHit: { borderRadius: 28 },
  fabGlass: { flexDirection: 'row', alignItems: 'center', gap: 10, borderRadius: 28, paddingHorizontal: 22, height: 56 },
  fabText: { color: c.onCoral, fontWeight: '700', fontSize: 16 },
})
