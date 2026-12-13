import { useSyncExternalStore } from 'react'
import { Alert, Modal, Platform, Pressable, StyleSheet, Text, View, type AlertButton, type AlertOptions } from 'react-native'
import { dark, useThemedStyles, type Colors } from '../lib/theme'

// iOS shows its own alert, which is Liquid Glass on iOS 26. Android's system alert is
// plain Material with all-caps text buttons, so Android draws this one in the app's style.
// Same arguments as Alert.alert, so a call site does not care which it gets.

type Pending = { id: number; title: string; message?: string; buttons: AlertButton[]; options?: AlertOptions }

let queue: Pending[] = []
let nextId = 1
const listeners = new Set<() => void>()
const emit = () => listeners.forEach((l) => l())
const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l) } }
const current = () => queue[0]

export function alert(title: string, message?: string, buttons?: AlertButton[], options?: AlertOptions) {
  if (Platform.OS !== 'android') return Alert.alert(title, message, buttons, options)
  queue = [...queue, { id: nextId++, title, message, buttons: buttons?.length ? buttons : [{ text: 'OK' }], options }]
  emit()
}

function close(d: Pending, then?: () => void) {
  queue = queue.filter((q) => q.id !== d.id)
  emit()
  then?.()
}

/** Mounted once at the root: draws the dialog at the front of the queue. Nothing on iOS. */
export function DialogHost() {
  const d = useSyncExternalStore(subscribe, current)
  if (Platform.OS !== 'android') return null
  return (
    <Modal visible={!!d} transparent animationType="fade" statusBarTranslucent navigationBarTranslucent
      onRequestClose={() => d && dismiss(d)}>
      {d && <Dialog key={d.id} d={d} />}
    </Modal>
  )
}

/** Back or a tap outside: the same as Cancel when there is one, otherwise only when the caller allows it. */
function dismiss(d: Pending) {
  const cancel = d.buttons.find((b) => b.style === 'cancel')
  if (cancel) return close(d, () => cancel.onPress?.())
  if (d.buttons.length === 1) return close(d, () => d.buttons[0].onPress?.())
  if (d.options?.cancelable) close(d, () => d.options?.onDismiss?.())
}

function Dialog({ d }: { d: Pending }) {
  const { c, s } = useThemedStyles(makeStyles)
  // Cancel first in a row (left), last in a stack (bottom), as on both platforms.
  const cancel = d.buttons.filter((b) => b.style === 'cancel')
  const actions = d.buttons.filter((b) => b.style !== 'cancel')
  const stacked = d.buttons.length > 2 || d.buttons.some((b) => (b.text ?? '').length > 12)
  const ordered = stacked ? [...actions, ...cancel] : [...cancel, ...actions]
  return (
    <View style={s.wrap}>
      <Pressable style={StyleSheet.absoluteFill} onPress={() => dismiss(d)} accessibilityLabel="Close" />
      <View style={s.card} accessibilityViewIsModal accessibilityLiveRegion="assertive">
        <Text style={s.title} accessibilityRole="header">{d.title}</Text>
        {!!d.message && <Text style={s.message}>{d.message}</Text>}
        <View style={[s.buttons, stacked && s.stack]}>
          {ordered.map((b, i) => {
            const kind = b.style === 'cancel' ? s.cancel : b.style === 'destructive' ? s.danger : s.primary
            const ink = b.style === 'cancel' ? c.ink : b.style === 'destructive' ? c.dangerInk : c.onCoral
            return (
              <Pressable key={`${i}-${b.text}`} accessibilityRole="button" onPress={() => close(d, () => b.onPress?.())}
                style={({ pressed }) => [s.button, !stacked && s.grow, kind, pressed && s.pressed]}>
                <Text style={[s.label, { color: ink }]} numberOfLines={1}>{b.text}</Text>
              </Pressable>
            )
          })}
        </View>
      </View>
    </View>
  )
}

const makeStyles = (c: Colors) => StyleSheet.create({
  wrap: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 28, backgroundColor: 'rgba(0,0,0,0.45)' },
  card: {
    width: '100%', maxWidth: 360, backgroundColor: c.surface, borderRadius: 28, padding: 24, gap: 10,
    borderWidth: c === dark ? StyleSheet.hairlineWidth : 0, borderColor: c.line, elevation: 12,
  },
  title: { fontSize: 20, fontWeight: '700', color: c.ink },
  message: { fontSize: 15, lineHeight: 22, color: c.muted },
  buttons: { flexDirection: 'row', gap: 10, marginTop: 14 },
  stack: { flexDirection: 'column' },
  button: { minHeight: 48, borderRadius: 24, paddingHorizontal: 18, alignItems: 'center', justifyContent: 'center' },
  grow: { flex: 1 },
  cancel: { backgroundColor: c.sand },
  primary: { backgroundColor: c.coral },
  danger: { backgroundColor: c.sand },
  pressed: { opacity: 0.8 },
  label: { fontSize: 16, fontWeight: '600' },
})
