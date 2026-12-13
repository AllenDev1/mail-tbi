import { Modal, Pressable, StyleSheet, Text, View } from 'react-native'
import Animated, { SlideInDown } from 'react-native-reanimated'
import { SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context'
import { dark, useThemedStyles, type Colors } from '../lib/theme'
import { Icon, type IconName } from './Icon'

export interface SheetOption {
  label: string
  icon: IconName
  danger?: boolean
  onPress: () => void
}

type Props = { title?: string; subtitle?: string; options: SheetOption[] | null; onClose: () => void }

/** A floating card of actions above the bottom edge, with a Cancel button; the same on iOS and Android. */
export function ActionSheet(props: Props) {
  // The Modal is its own window on Android: the app's safe-area insets read 0 inside it,
  // which put the last option under the gesture bar. Its own provider measures the Modal.
  return (
    <Modal visible={!!props.options} transparent animationType="fade" onRequestClose={props.onClose} statusBarTranslucent navigationBarTranslucent>
      <SafeAreaProvider>
        <Sheet {...props} />
      </SafeAreaProvider>
    </Modal>
  )
}

function Sheet({ title, subtitle, options, onClose }: Props) {
  const { c, s } = useThemedStyles(makeStyles)
  const insets = useSafeAreaInsets()
  return (
    <View style={s.backdrop}>
      <Pressable style={StyleSheet.absoluteFill} onPress={onClose} accessibilityLabel="Close menu" accessibilityRole="button" />
      <Animated.View entering={SlideInDown.duration(240)} style={[s.wrap, { paddingBottom: insets.bottom + 12 }]}>
        <View style={s.card} accessibilityViewIsModal>
          {!!title && (
            <View style={s.head}>
              <Text style={s.title} numberOfLines={1}>{title}</Text>
              {!!subtitle && <Text style={s.subtitle} numberOfLines={1}>{subtitle}</Text>}
            </View>
          )}
          {options?.map((o) => (
            <Pressable key={o.label} accessibilityRole="button" onPress={() => { onClose(); o.onPress() }}
              style={({ pressed }) => [s.option, pressed && { backgroundColor: c.sand }]}>
              <View style={[s.badge, o.danger && { backgroundColor: c.dangerBg }]}>
                <Icon name={o.icon} size={20} color={o.danger ? c.dangerInk : c.link} />
              </View>
              <Text style={[s.optionText, o.danger && { color: c.dangerInk }]}>{o.label}</Text>
            </Pressable>
          ))}
        </View>
        <Pressable onPress={onClose} accessibilityRole="button"
          style={({ pressed }) => [s.cancel, pressed && { opacity: 0.8 }]}>
          <Text style={s.cancelText}>Cancel</Text>
        </Pressable>
      </Animated.View>
    </View>
  )
}

const makeStyles = (c: Colors) => StyleSheet.create({
  backdrop: { flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(0,0,0,0.45)' },
  wrap: { paddingHorizontal: 12, gap: 10 },
  card: {
    backgroundColor: c.surface, borderRadius: 28, paddingVertical: 8, overflow: 'hidden',
    borderWidth: c === dark ? StyleSheet.hairlineWidth : 0, borderColor: c.line,
  },
  head: { paddingHorizontal: 20, paddingTop: 12, paddingBottom: 8, gap: 2 },
  title: { fontSize: 17, fontWeight: '700', color: c.ink },
  subtitle: { fontSize: 14, color: c.muted },
  option: { flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 16, minHeight: 60 },
  badge: { width: 40, height: 40, borderRadius: 20, backgroundColor: c.sand, alignItems: 'center', justifyContent: 'center' },
  optionText: { fontSize: 16, fontWeight: '500', color: c.ink },
  cancel: {
    minHeight: 54, borderRadius: 27, backgroundColor: c.surface, alignItems: 'center', justifyContent: 'center',
    borderWidth: c === dark ? StyleSheet.hairlineWidth : 0, borderColor: c.line,
  },
  cancelText: { fontSize: 16, fontWeight: '600', color: c.ink },
})
