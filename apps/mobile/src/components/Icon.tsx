import Svg, { Path } from 'react-native-svg'

// The web app's stroke icons (apps/web/src/components/Icons.tsx), so both apps look alike.
// Keep the shared names in step when one of them changes.
const paths = {
  inbox: 'M3 13h5l2 3h4l2-3h5M5 5h14l2 8v6H3v-6z',
  star: 'M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1L3.2 9.5l6.1-.9z',
  send: 'M4 12l16-8-6 16-2-7z',
  draft: 'M4 20h4L19 9l-4-4L4 16zM14 6l4 4',
  archive: 'M3 4h18v4H3zM5 8v12h14V8M10 12h4',
  trash: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13',
  spam: 'M12 3l9 16H3zM12 10v4M12 17v.5',
  folder: 'M3 6h6l2 2h10v11H3z',
  pencil: 'M4 20h4L19 9l-4-4L4 16z',
  search: 'M10.5 17a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13zM15.5 15.5L21 21',
  back: 'M15 5l-7 7 7 7',
  reply: 'M10 8L4 13l6 5M4 13h11a5 5 0 0 1 5 5',
  replyAll: 'M13 8l-5 5 5 5M8 8l-5 5 5 5M8 13h8a5 5 0 0 1 5 5',
  forward: 'M14 8l6 5-6 5M20 13H9a5 5 0 0 0-5 5',
  mailOpen: 'M3 10l9-6 9 6v10H3zM3 10l9 6 9-6',
  mail: 'M3 6h18v12H3zM3 6l9 7 9-7',
  close: 'M6 6l12 12M18 6L6 18',
  clip: 'M20 11l-8 8a5 5 0 0 1-7-7l8-8a3.5 3.5 0 0 1 5 5l-8 8a2 2 0 0 1-3-3l7-7',
  shield: 'M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z',
  logout: 'M15 4h4v16h-4M10 16l4-4-4-4M14 12H3',
  chevronR: 'M9 6l6 6-6 6',
  chevronD: 'M6 9l6 6 6-6',
  check: 'M5 12l5 5 9-10',
  copy: 'M9 9h11v11H9zM5 15H4V4h11v1',
  bold: 'M7 5h6a3.5 3.5 0 0 1 0 7H7zM7 12h7a3.5 3.5 0 0 1 0 7H7z',
  italic: 'M10 5h8M6 19h8M14 5l-4 14',
  underline: 'M7 4v7a5 5 0 0 0 10 0V4M5 20h14',
  strike: 'M4 12h16M16.5 7.5C15.7 6 14 5 12 5c-2.5 0-4.5 1.4-4.5 3.3 0 1.5 1 2.4 2.7 3M8 16.5C8.8 18 10.3 19 12.3 19c2.6 0 4.5-1.5 4.5-3.5 0-.6-.1-1.1-.4-1.5',
  listBullet: 'M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01',
  listNumber: 'M10 6h10M10 12h10M10 18h10M4 4.5l1.5-1V9M3.5 13.5a1.5 1.5 0 0 1 2.8.7c0 1.3-2.8 2.4-2.8 4.3h3',
  quote: 'M5 5v14M9 7h11M9 12h11M9 17h7',
  eye: 'M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z',
  eyeOff: 'M3 3l18 18M10.6 5.1Q11.3 5 12 5c6.5 0 10 7 10 7a17 17 0 0 1-3 3.9M6.6 6.6C3.8 8.4 2 12 2 12s3.5 7 10 7a9.7 9.7 0 0 0 5.4-1.6M9.9 9.9a3 3 0 0 0 4.2 4.2',
  more: 'M5 12h.01M12 12h.01M19 12h.01',
  key: 'M14.5 10a4.5 4.5 0 1 0-4.3 4.5L8 17v3h3v-2h2v-2l1.5-1.5M16 8h.01',
  lock: 'M5 11h14v10H5zM8 11V7a4 4 0 0 1 8 0v4',
  devices: 'M4 5h12v9H4zM2 18h16M18 9h4v11h-4z',
  apps: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z',
  plus: 'M12 5v14M5 12h14',
  menu: 'M4 7h16M4 12h16M4 17h16',
  image: 'M4 5h16v14H4zM4 16l5-5 4 4 2-2 5 5M15.5 9.5h.01',
  link: 'M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1',
  globe: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM3 12h18M12 3c2.4 2.5 3.6 5.5 3.6 9s-1.2 6.5-3.6 9c-2.4-2.5-3.6-5.5-3.6-9S9.6 5.5 12 3z',
  clock: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7v5l3 2',
  // Mobile only, for now: notification settings.
  bell: 'M6 17v-6a6 6 0 0 1 12 0v6l1.5 1.5h-15zM10 21h4',
} as const

export type IconName = keyof typeof paths

export function Icon({ name, size = 22, color, strokeWidth = 1.8, fill = 'none' }: {
  name: IconName; size?: number; color: string; strokeWidth?: number; fill?: string
}) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill={fill} stroke={color} strokeWidth={name === 'more' ? 3 : strokeWidth}
      strokeLinecap="round" strokeLinejoin="round" accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <Path d={paths[name]} />
    </Svg>
  )
}
