import { Modal, Pressable, StyleSheet, Text, View } from 'react-native'
import { SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context'
import { useThemedStyles, type Colors } from '../lib/theme'
import { Icon, type IconName } from './Icon'

export interface SheetOption {
  label: string
  icon: IconName
  danger?: boolean
  onPress: () => void
}

type Props = { title?: string; subtitle?: string; options: SheetOption[] | null; onClose: () => void }

/** A bottom sheet of actions; the same on iOS and Android, with icons. */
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
    <>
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
    </>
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
