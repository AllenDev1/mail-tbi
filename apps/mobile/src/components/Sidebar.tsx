import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import {
  Animated, BackHandler, Easing, Image, PanResponder, Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions,
} from 'react-native'
import { router } from 'expo-router'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import * as Haptics from 'expo-haptics'
import { useSession } from '../lib/session'
import { useThemedStyles, type Colors } from '../lib/theme'
import { Icon, type IconName } from './Icon'
import { Avatar } from './ui'

export interface SidebarItem {
  key: string
  label: string
  icon: IconName
  unread: number
  active: boolean
}

/** What the sidebar lists, supplied by the inbox. */
export interface SidebarContent {
  items: SidebarItem[]
  onSelect: (key: string) => void
}

interface SidebarApi {
  open: () => void
  close: () => void
  setContent: (content: SidebarContent | null) => void
}

const Ctx = createContext<SidebarApi | null>(null)

export function useSidebar(): SidebarApi {
  const api = useContext(Ctx)
  if (!api) throw new Error('useSidebar needs a SidebarHost')
  return api
}

/** How far the app moves aside, as a share of the screen width, and how much it shrinks. */
const SHIFT = 0.66
const SHRINK = 0.14
const RADIUS = 36

/**
 * The mailbox sidebar lives behind the app. Opening it slides the whole app (header
 * included) to the right and shrinks it into a card, and the menu comes up out of the
 * background. Tap the card, drag it back to the left, or press Back to close.
 */
export function SidebarHost({ children }: { children: ReactNode }) {
  const { s } = useThemedStyles(makeStyles)
  const { width } = useWindowDimensions()
  const [progress] = useState(() => new Animated.Value(0))
  const [open, setOpen] = useState(false)
  // Stays true while the close animation runs, so the card keeps its corners until it is back.
  const [shown, setShown] = useState(false)
  if (open && !shown) setShown(true)
  const [content, setContent] = useState<SidebarContent | null>(null)

  const openSidebar = useCallback(() => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {})
    setOpen(true)
  }, [])
  const close = useCallback(() => setOpen(false), [])

  useEffect(() => {
    Animated.timing(progress, {
      toValue: open ? 1 : 0, duration: open ? 320 : 260, useNativeDriver: true,
      easing: Easing.bezier(0.2, 0.8, 0.2, 1),
    }).start(({ finished }) => { if (finished && !open) setShown(false) })
  }, [open, progress])

  useEffect(() => {
    if (!open) return
    const sub = BackHandler.addEventListener('hardwareBackPress', () => { setOpen(false); return true })
    return () => sub.remove()
  }, [open])

  // Drag the card back to the left to close; let go past a third of the way (or flick) and it closes.
  const shift = width * SHIFT
  const pan = useMemo(() => PanResponder.create({
    onMoveShouldSetPanResponder: (_, g) => g.dx < -8 && Math.abs(g.dx) > Math.abs(g.dy),
    onPanResponderMove: (_, g) => progress.setValue(Math.max(0, Math.min(1, 1 + g.dx / shift))),
    onPanResponderRelease: (_, g) => {
      if (g.dx < -shift / 3 || g.vx < -0.5) setOpen(false)
      else Animated.spring(progress, { toValue: 1, useNativeDriver: true, bounciness: 0 }).start()
    },
    onPanResponderTerminate: () => Animated.spring(progress, { toValue: 1, useNativeDriver: true, bounciness: 0 }).start(),
  }), [progress, shift])

  const card = useMemo(() => ({
    transform: [
      { translateX: progress.interpolate({ inputRange: [0, 1], outputRange: [0, shift] }) },
      { scale: progress.interpolate({ inputRange: [0, 1], outputRange: [1, 1 - SHRINK] }) },
    ],
  }), [progress, shift])
  const menu = useMemo(() => ({
    opacity: progress,
    transform: [
      { translateX: progress.interpolate({ inputRange: [0, 1], outputRange: [-48, 0] }) },
      { scale: progress.interpolate({ inputRange: [0, 1], outputRange: [0.92, 1] }) },
    ],
  }), [progress])

  const api = useMemo(() => ({ open: openSidebar, close, setContent }), [openSidebar, close])

  return (
    <Ctx.Provider value={api}>
      <View style={s.bg}>
        {shown && (
          <Animated.View style={[StyleSheet.absoluteFill, menu]} accessibilityViewIsModal>
            {/* Fills the space left of the card: its left edge sits at (0.5 + SHIFT - (1 - SHRINK) / 2) of the width. */}
            <Menu content={content} close={close} width={width * (0.5 + SHIFT - (1 - SHRINK) / 2) - 16} />
          </Animated.View>
        )}
        <Animated.View style={[s.card, shown && { borderRadius: RADIUS }, card]}>
          <View style={[s.cardInner, shown && { borderRadius: RADIUS }]} importantForAccessibility={shown ? 'no-hide-descendants' : 'auto'}
            accessibilityElementsHidden={shown}>
            {children}
          </View>
          {shown && (
            <View style={StyleSheet.absoluteFill} {...pan.panHandlers}>
              <Pressable style={{ flex: 1 }} onPress={close} accessibilityRole="button" accessibilityLabel="Close mailboxes" />
            </View>
          )}
        </Animated.View>
      </View>
    </Ctx.Provider>
  )
}

function Menu({ content, close, width }: { content: SidebarContent | null; close: () => void; width: number }) {
  const { c, s } = useThemedStyles(makeStyles)
  const insets = useSafeAreaInsets()
  const { me } = useSession()
  const name = me.displayName || me.login
  const go = (fn: () => void) => { close(); fn() }
  const account = () => go(() => router.push('/account'))

  return (
    <View style={[s.menu, { width, paddingTop: insets.top + 16, paddingBottom: insets.bottom + 16 }]}>
      <View style={s.brand}>
        <View style={s.lead}><Image source={require('../../assets/logo-mark.png')} style={s.logo} resizeMode="contain" /></View>
        <Text style={s.brandText} numberOfLines={2}><Text style={s.brandBold}>The Brilliant Ideas</Text> Mail</Text>
      </View>

      <Pressable onPress={account} accessibilityRole="button" accessibilityLabel={`${name}, account and settings`}
        style={({ pressed }) => [s.me, pressed && { backgroundColor: c.sand }]}>
        <Avatar name={name} seed={me.login} size={40} />
        <View style={{ flex: 1 }}>
          <Text style={s.meName} numberOfLines={1}>{name}</Text>
          <Text style={s.meLogin} numberOfLines={1}>{me.login}</Text>
        </View>
      </Pressable>

      <ScrollView style={{ flex: 1 }} contentContainerStyle={s.list}>
        {content?.items.map((v) => (
          <Pressable key={v.key} onPress={() => go(() => content.onSelect(v.key))}
            accessibilityRole="button" accessibilityState={{ selected: v.active }}
            accessibilityLabel={`${v.label}${v.unread ? `, ${v.unread} unread` : ''}`}
            style={({ pressed }) => [s.row, v.active && s.rowActive, pressed && !v.active && { backgroundColor: c.sand }]}>
            <View style={s.lead}><Icon name={v.icon} size={22} color={v.active ? c.activeInk : c.ink2} /></View>
            <Text style={[s.rowText, v.active && s.rowTextActive]} numberOfLines={1}>{v.label}</Text>
            {v.unread > 0 && <Text style={[s.unread, v.active && s.rowTextActive]}>{v.unread > 999 ? '999+' : v.unread}</Text>}
          </Pressable>
        ))}
        <View style={s.divider} />
        <Pressable onPress={account} accessibilityRole="button"
          style={({ pressed }) => [s.row, pressed && { backgroundColor: c.sand }]}>
          <View style={s.lead}><Icon name="shield" size={22} color={c.ink2} /></View>
          <Text style={s.rowText} numberOfLines={1}>Account and settings</Text>
        </Pressable>
      </ScrollView>

      <Text style={s.foot}>Company-hosted · encrypted at rest</Text>
    </View>
  )
}

const makeStyles = (c: Colors) => StyleSheet.create({
  bg: { flex: 1, backgroundColor: c.paper },
  card: {
    flex: 1, backgroundColor: c.surface,
    shadowColor: '#000', shadowOpacity: 0.28, shadowRadius: 24, shadowOffset: { width: -6, height: 0 }, elevation: 24,
  },
  cardInner: { flex: 1, overflow: 'hidden' },
  menu: { flex: 1, paddingHorizontal: 10 },
  // Every row: the same padding, then a 40-wide slot for its logo, avatar or icon, then the text,
  // so the logo, avatar and icons share a centre line and all the text starts in one column.
  lead: { width: 40, alignItems: 'center', justifyContent: 'center' },
  brand: { flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 12, paddingBottom: 18 },
  logo: { width: 30, height: 36 },
  brandText: { flexShrink: 1, fontSize: 16, color: c.muted },
  brandBold: { fontWeight: '800', color: c.ink },
  me: { flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 12, paddingVertical: 10, borderRadius: 16 },
  meName: { fontSize: 15, fontWeight: '700', color: c.ink },
  meLogin: { fontSize: 13, color: c.muted },
  list: { paddingTop: 12, paddingBottom: 8, gap: 2 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 50, paddingHorizontal: 12, borderRadius: 25 },
  rowActive: { backgroundColor: c.activeBg },
  rowText: { flex: 1, fontSize: 16, fontWeight: '600', color: c.ink2 },
  rowTextActive: { color: c.activeInk, fontWeight: '700' },
  unread: { fontSize: 14, fontWeight: '700', color: c.ink2 },
  divider: { height: StyleSheet.hairlineWidth, backgroundColor: c.line, marginVertical: 10, marginHorizontal: 12 },
  foot: { paddingHorizontal: 12, paddingTop: 8, fontSize: 12, color: c.muted },
})
