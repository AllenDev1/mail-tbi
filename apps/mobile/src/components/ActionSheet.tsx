import { Modal, Pressable, StyleSheet, Text, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useThemedStyles, type Colors } from '../lib/theme'
import { Icon, type IconName } from './Icon'

export interface SheetOption {
  label: string
  icon: IconName
  danger?: boolean
  onPress: () => void
}

/** A bottom sheet of actions; the same on iOS and Android, with icons. */
export function ActionSheet({ title, subtitle, options, onClose }: {
  title?: string; subtitle?: string; options: SheetOption[] | null; onClose: () => void
}) {
  const { c, s } = useThemedStyles(makeStyles)
  const insets = useSafeAreaInsets()
  return (
    <Modal visible={!!options} transparent animationType="fade" onRequestClose={onClose} statusBarTranslucent navigationBarTranslucent>
      <Pressable style={s.backdrop} onPress={onClose} accessibilityLabel="Close menu" accessibilityRole="button" />
      <View style={[s.sheet, { paddingBottom: insets.bottom + 8 }]} accessibilityViewIsModal>
        <View style={s.grabber} />
        {!!title && (
          <View style={s.head}>
            <Text style={s.title} numberOfLines={1}>{title}</Text>
            {!!subtitle && <Text style={s.subtitle} numberOfLines={1}>{subtitle}</Text>}
          </View>
        )}
        {options?.map((o) => (
          <Pressable key={o.label} accessibilityRole="button" onPress={() => { onClose(); o.onPress() }}
            style={({ pressed }) => [s.option, pressed && { backgroundColor: c.sand }]}>
            <Icon name={o.icon} size={22} color={o.danger ? c.dangerInk : c.ink} />
            <Text style={[s.optionText, o.danger && { color: c.dangerInk }]}>{o.label}</Text>
          </Pressable>
        ))}
      </View>
    </Modal>
  )
}

const makeStyles = (c: Colors) => StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.35)' },
  sheet: { backgroundColor: c.surface, borderTopLeftRadius: 20, borderTopRightRadius: 20, paddingTop: 8 },
  grabber: { alignSelf: 'center', width: 36, height: 5, borderRadius: 3, backgroundColor: c.line, marginBottom: 6 },
  head: { paddingHorizontal: 20, paddingVertical: 10, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: c.line, gap: 2 },
  title: { fontSize: 16, fontWeight: '700', color: c.ink },
  subtitle: { fontSize: 14, color: c.muted },
  option: { flexDirection: 'row', alignItems: 'center', gap: 16, paddingHorizontal: 20, minHeight: 54 },
  optionText: { fontSize: 16, color: c.ink },
})
