import { memo, useRef } from 'react'
import { Pressable, StyleSheet, Text, View, useWindowDimensions } from 'react-native'
import Swipeable, { SwipeDirection, type SwipeableMethods } from 'react-native-gesture-handler/ReanimatedSwipeable'
import Animated, { interpolate, useAnimatedStyle, type SharedValue } from 'react-native-reanimated'
import { displayName, shortDate, type EmailSummary } from '@tbi/jmap'
import { useThemedStyles, type Colors } from '../lib/theme'
import { Icon, type IconName } from './Icon'
import { Avatar } from './ui'

export interface SwipeAction {
  label: string
  icon: IconName
  color: string
  /** Return false to put the row back (for example when a confirmation was cancelled). */
  run: () => boolean | void | Promise<boolean | void>
}

interface Props {
  email: EmailSummary
  outgoing: boolean
  onOpen: (e: EmailSummary) => void
  onLongPress: (e: EmailSummary) => void
  onStar: (e: EmailSummary) => void
  /** Swipe right. */
  start?: SwipeAction
  /** Swipe left. */
  end?: SwipeAction
}

function ActionPanel({ action, side, drag, width }: { action: SwipeAction; side: 'start' | 'end'; drag: SharedValue<number>; width: number }) {
  const { s } = useThemedStyles(makeStyles)
  // The icon grows once the swipe passes the point where letting go acts.
  const iconStyle = useAnimatedStyle(() => {
    const d = Math.abs(drag.value)
    return { transform: [{ scale: interpolate(d, [0, width * THRESHOLD, width * THRESHOLD + 1], [0.8, 0.9, 1.15], 'clamp') }] }
  })
  return (
    <View style={[s.panel, { width, backgroundColor: action.color, justifyContent: side === 'start' ? 'flex-start' : 'flex-end' }]}>
      <Animated.View style={[s.panelInner, iconStyle]}>
        <Icon name={action.icon} size={24} color="#ffffff" strokeWidth={2} />
        <Text style={s.panelText}>{action.label}</Text>
      </Animated.View>
    </View>
  )
}

const THRESHOLD = 0.32

function MessageRowImpl({ email: e, outgoing, onOpen, onLongPress, onStar, start, end }: Props) {
  const { c, s } = useThemedStyles(makeStyles)
  const { width } = useWindowDimensions()
  const ref = useRef<SwipeableMethods>(null)
  const unread = !e.keywords.$seen
  const flagged = !!e.keywords.$flagged
  const person = outgoing ? e.to?.[0] : e.from?.[0]
  const who = displayName(person)
  const others = (outgoing ? e.to?.length ?? 0 : 0) - 1

  async function fire(dir: SwipeDirection) {
    const action = dir === SwipeDirection.RIGHT ? start : end
    if (!action) return
    const keep = await action.run()
    if (keep === false) ref.current?.close()
  }

  const label = `${unread ? 'Unread. ' : ''}${flagged ? 'Starred. ' : ''}${outgoing ? 'To' : 'From'} ${who}. ${e.subject || 'No subject'}. ${e.preview}. ${shortDate(e.receivedAt)}`

  return (
    <Swipeable ref={ref} friction={1.4} overshootFriction={8}
      leftThreshold={width * THRESHOLD} rightThreshold={width * THRESHOLD}
      renderLeftActions={start ? (_p, drag) => <ActionPanel action={start} side="start" drag={drag} width={width} /> : undefined}
      renderRightActions={end ? (_p, drag) => <ActionPanel action={end} side="end" drag={drag} width={width} /> : undefined}
      onSwipeableWillOpen={fire}>
      <Pressable onPress={() => onOpen(e)} onLongPress={() => onLongPress(e)} delayLongPress={350}
        accessibilityRole="button" accessibilityLabel={label}
        accessibilityHint="Opens the conversation. Swipe or long press for more actions."
        accessibilityActions={[
          ...(start ? [{ name: 'start', label: start.label }] : []),
          ...(end ? [{ name: 'end', label: end.label }] : []),
          { name: 'star', label: flagged ? 'Unstar' : 'Star' },
        ]}
        onAccessibilityAction={(ev) => {
          if (ev.nativeEvent.actionName === 'start') void start?.run()
          if (ev.nativeEvent.actionName === 'end') void end?.run()
          if (ev.nativeEvent.actionName === 'star') onStar(e)
        }}
        style={({ pressed }) => [s.row, pressed && { backgroundColor: c.sand }]}>
        <View style={s.dotCol}>{unread && <View style={s.dot} />}</View>
        <Avatar name={who} seed={person?.email ?? who} size={42} />
        <View style={s.main}>
          <View style={s.line}>
            <Text numberOfLines={1} style={[s.who, unread && s.strong]}>
              {outgoing ? `To: ${who}` : who}{others > 0 ? <Text style={s.muted}>{`  +${others}`}</Text> : null}
            </Text>
            {e.hasAttachment && <Icon name="clip" size={14} color={c.muted} />}
            <Text style={[s.date, unread && { color: c.ink, fontWeight: '700' }]}>{shortDate(e.receivedAt)}</Text>
          </View>
          <View style={s.line}>
            <View style={{ flex: 1, gap: 2 }}>
              <Text numberOfLines={1} style={[s.subject, unread && s.strong]}>{e.subject || '(no subject)'}</Text>
              <Text numberOfLines={2} style={s.preview}>{e.preview.replace(/\s+/g, ' ').trim()}</Text>
            </View>
            <Pressable onPress={() => onStar(e)} hitSlop={12} accessibilityRole="button" accessibilityLabel={flagged ? 'Unstar' : 'Star'}
              style={s.star}>
              <Icon name="star" size={20} color={flagged ? c.gold : c.line} fill={flagged ? c.gold : 'none'} />
            </Pressable>
          </View>
        </View>
      </Pressable>
    </Swipeable>
  )
}

export const MessageRow = memo(MessageRowImpl)

const makeStyles = (c: Colors) => StyleSheet.create({
  row: { flexDirection: 'row', gap: 12, paddingVertical: 12, paddingRight: 14, backgroundColor: c.surface, alignItems: 'flex-start' },
  dotCol: { width: 12, alignItems: 'flex-end', paddingTop: 18 },
  dot: { width: 8, height: 8, borderRadius: 4, backgroundColor: c.coral },
  main: { flex: 1, gap: 3 },
  line: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  who: { flex: 1, fontSize: 16, color: c.ink },
  strong: { fontWeight: '700' },
  muted: { color: c.muted, fontWeight: '400' },
  date: { fontSize: 13, color: c.muted },
  subject: { fontSize: 15, color: c.ink },
  preview: { fontSize: 14, lineHeight: 19, color: c.muted },
  star: { alignSelf: 'flex-start', paddingTop: 2, paddingLeft: 6 },
  panel: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 28 },
  panelInner: { alignItems: 'center', gap: 4 },
  panelText: { color: '#ffffff', fontWeight: '700', fontSize: 13 },
})
