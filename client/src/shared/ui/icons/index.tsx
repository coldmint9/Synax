import type { ComponentType, SVGProps } from 'react'

import { AnimateIcon, type AnimateIconProps } from '@animate-ui/react/icons'

import { Activity as ActivityBase } from './animate/activity'
import { Archive as ArchiveBase } from './animate/archive'
import { ArrowDown as ArrowDownBase } from './animate/arrow-down'
import { ArrowLeft as ArrowLeftBase } from './animate/arrow-left'
import { ArrowRight as ArrowRightBase } from './animate/arrow-right'
import { ArrowUp as ArrowUpBase } from './animate/arrow-up'
import { Bell as BellBase } from './animate/bell'
import { BookOpen as BookOpenBase } from './animate/book-open'
import { Bot as BotBase } from './animate/bot'
import { BotMessageSquare as BotMessageSquareBase } from './animate/bot-message-square'
import { CalendarDays as CalendarDaysBase } from './animate/calendar-days'
import { Check as CheckBase } from './animate/check'
import { ChevronDown as ChevronDownBase } from './animate/chevron-down'
import { ChevronLeft as ChevronLeftBase } from './animate/chevron-left'
import { ChevronRight as ChevronRightBase } from './animate/chevron-right'
import { ChevronUp as ChevronUpBase } from './animate/chevron-up'
import { CircleAlert as CircleAlertBase } from './animate/circle-alert'
import { CircleCheck as CircleCheckBase } from './animate/circle-check'
import { CircleCheckBig as CircleCheckBigBase } from './animate/circle-check-big'
import { CircleX as CircleXBase } from './animate/circle-x'
import { Clipboard as ClipboardBase } from './animate/clipboard'
import { ClipboardCheck as ClipboardCheckBase } from './animate/clipboard-check'
import { ClipboardList as ClipboardListBase } from './animate/clipboard-list'
import { Clock3 as Clock3Base } from './animate/clock-3'
import { CloudUpload as CloudUploadBase } from './animate/cloud-upload'
import { CodeXml as CodeXmlBase } from './animate/code-xml'
import { Compass as CompassBase } from './animate/compass'
import { Copy as CopyBase } from './animate/copy'
import { Download as DownloadBase } from './animate/download'
import { Ellipsis as EllipsisBase } from './animate/ellipsis'
import { ExternalLink as ExternalLinkBase } from './animate/external-link'
import { File as FileBase } from './animate/file'
import { FilePlus as FilePlusBase } from './animate/file-plus'
import { FileText as FileTextBase } from './animate/file-text'
import { FileX as FileXBase } from './animate/file-x'
import { Folder as FolderBase } from './animate/folder'
import { FolderOpen as FolderOpenBase } from './animate/folder-open'
import { Gauge as GaugeBase } from './animate/gauge'
import { Globe as GlobeBase } from './animate/globe'
import { Image as ImageBase } from './animate/image'
import { Info as InfoBase } from './animate/info'
import { KeyRound as KeyRoundBase } from './animate/key-round'
import { Layers as LayersBase } from './animate/layers'
import { Layers2 as Layers2Base } from './animate/layers-2'
import { List as ListBase } from './animate/list'
import { LoaderCircle as LoaderCircleBase } from './animate/loader-circle'
import { LogOut as LogOutBase } from './animate/log-out'
import { MessageCircle as MessageCircleBase } from './animate/message-circle'
import { MessageCircleQuestion as MessageCircleQuestionBase } from './animate/message-circle-question'
import { MessageSquare as MessageSquareBase } from './animate/message-square'
import { Minus as MinusBase } from './animate/minus'
import { Moon as MoonBase } from './animate/moon'
import { Palette as PaletteBase } from './animate/palette'
import { PanelLeftClose as PanelLeftCloseBase } from './animate/panel-left-close'
import { PanelLeftOpen as PanelLeftOpenBase } from './animate/panel-left-open'
import { PanelRightClose as PanelRightCloseBase } from './animate/panel-right-close'
import { PanelRightOpen as PanelRightOpenBase } from './animate/panel-right-open'
import { Paperclip as PaperclipBase } from './animate/paperclip'
import { Pause as PauseBase } from './animate/pause'
import { Pencil as PencilBase } from './animate/pencil'
import { Pin as PinBase } from './animate/pin'
import { PinOff as PinOffBase } from './animate/pin-off'
import { Play as PlayBase } from './animate/play'
import { Plus as PlusBase } from './animate/plus'
import { RefreshCw as RefreshCwBase } from './animate/refresh-cw'
import { RotateCcw as RotateCcwBase } from './animate/rotate-ccw'
import { RotateCw as RotateCwBase } from './animate/rotate-cw'
import { Route as RouteBase } from './animate/route'
import { Save as SaveBase } from './animate/save'
import { Scissors as ScissorsBase } from './animate/scissors'
import { Search as SearchBase } from './animate/search'
import { Send as SendBase } from './animate/send'
import { Settings as SettingsBase } from './animate/settings'
import { ShieldCheck as ShieldCheckBase } from './animate/shield-check'
import { SlidersHorizontal as SlidersHorizontalBase } from './animate/sliders-horizontal'
import { Sparkles as SparklesBase } from './animate/sparkles'
import { Sun as SunBase } from './animate/sun'
import { Tag as TagBase } from './animate/tag'
import { Terminal as TerminalBase } from './animate/terminal'
import { Trash2 as Trash2Base } from './animate/trash-2'
import { TriangleAlert as TriangleAlertBase } from './animate/triangle-alert'
import { Undo2 as Undo2Base } from './animate/undo-2'
import { Upload as UploadBase } from './animate/upload'
import { Users as UsersBase } from './animate/users'
import { WandSparkles as WandSparklesBase } from './animate/wand-sparkles'
import { Wifi as WifiBase } from './animate/wifi'
import { WifiOff as WifiOffBase } from './animate/wifi-off'
import { X as XBase } from './animate/x'
import { Zap as ZapBase } from './animate/zap'

export { AnimateIcon, type AnimateIconProps }

export type IconComponentProps = Omit<SVGProps<SVGSVGElement>, 'ref' | 'size'> & {
  size?: number
  animation?: string
  animate?: boolean | string
  animateOnHover?: boolean | string
  animateOnTap?: boolean | string
  animateOnView?: boolean | string
  loop?: boolean
  loopDelay?: number
  delay?: number
  speed?: number
}

export type IconComponent = ComponentType<IconComponentProps>





function animated<P extends object>(Base: ComponentType<P>, slug: string): IconComponent {
  const Icon = Base as unknown as ComponentType<
    IconComponentProps & { animateOnHover?: boolean | string }
  >
  function AnimatedIcon({ className, ...props }: IconComponentProps) {
    const classes = `lucide lucide-${slug}${className ? ` ${className}` : ''}`
    const hover = typeof IntersectionObserver === 'undefined' ? undefined : true
    return <Icon animateOnHover={hover} size={24} className={classes} {...props} />
  }
  const source = Base as { displayName?: string; name?: string }
  AnimatedIcon.displayName = source.displayName ?? source.name ?? 'AnimatedIcon'
  return AnimatedIcon
}

export const Activity = animated(ActivityBase, 'activity')
export const Archive = animated(ArchiveBase, 'archive')
export const ArrowDown = animated(ArrowDownBase, 'arrow-down')
export const ArrowLeft = animated(ArrowLeftBase, 'arrow-left')
export const ArrowRight = animated(ArrowRightBase, 'arrow-right')
export const ArrowUp = animated(ArrowUpBase, 'arrow-up')
export const Bell = animated(BellBase, 'bell')
export const BookOpen = animated(BookOpenBase, 'book-open')
export const Bot = animated(BotBase, 'bot')
export const BotMessageSquare = animated(BotMessageSquareBase, 'bot-message-square')
export const CalendarDays = animated(CalendarDaysBase, 'calendar-days')
export const Check = animated(CheckBase, 'check')
export const ChevronDown = animated(ChevronDownBase, 'chevron-down')
export const ChevronLeft = animated(ChevronLeftBase, 'chevron-left')
export const ChevronRight = animated(ChevronRightBase, 'chevron-right')
export const ChevronUp = animated(ChevronUpBase, 'chevron-up')
export const CircleAlert = animated(CircleAlertBase, 'circle-alert')
export const CircleCheck = animated(CircleCheckBase, 'circle-check')
export const CircleCheckBig = animated(CircleCheckBigBase, 'circle-check-big')
export const CircleX = animated(CircleXBase, 'circle-x')
export const Clipboard = animated(ClipboardBase, 'clipboard')
export const ClipboardCheck = animated(ClipboardCheckBase, 'clipboard-check')
export const ClipboardList = animated(ClipboardListBase, 'clipboard-list')
export const Clock3 = animated(Clock3Base, 'clock-3')
export const CloudUpload = animated(CloudUploadBase, 'cloud-upload')
export const CodeXml = animated(CodeXmlBase, 'code-xml')
export const Compass = animated(CompassBase, 'compass')
export const Copy = animated(CopyBase, 'copy')
export const Download = animated(DownloadBase, 'download')
export const Ellipsis = animated(EllipsisBase, 'ellipsis')
export const ExternalLink = animated(ExternalLinkBase, 'external-link')
export const File = animated(FileBase, 'file')
export const FilePlus = animated(FilePlusBase, 'file-plus')
export const FileText = animated(FileTextBase, 'file-text')
export const FileX = animated(FileXBase, 'file-x')
export const Folder = animated(FolderBase, 'folder')
export const FolderOpen = animated(FolderOpenBase, 'folder-open')
export const Gauge = animated(GaugeBase, 'gauge')
export const Globe = animated(GlobeBase, 'globe')
export const Image = animated(ImageBase, 'image')
export const Info = animated(InfoBase, 'info')
export const KeyRound = animated(KeyRoundBase, 'key-round')
export const Layers = animated(LayersBase, 'layers')
export const Layers2 = animated(Layers2Base, 'layers-2')
export const List = animated(ListBase, 'list')
export const LoaderCircle = animated(LoaderCircleBase, 'loader-circle')
export const LogOut = animated(LogOutBase, 'log-out')
export const MessageCircle = animated(MessageCircleBase, 'message-circle')
export const MessageCircleQuestion = animated(MessageCircleQuestionBase, 'message-circle-question')
export const MessageSquare = animated(MessageSquareBase, 'message-square')
export const Minus = animated(MinusBase, 'minus')
export const Moon = animated(MoonBase, 'moon')
export const Palette = animated(PaletteBase, 'palette')
export const PanelLeftClose = animated(PanelLeftCloseBase, 'panel-left-close')
export const PanelLeftOpen = animated(PanelLeftOpenBase, 'panel-left-open')
export const PanelRightClose = animated(PanelRightCloseBase, 'panel-right-close')
export const PanelRightOpen = animated(PanelRightOpenBase, 'panel-right-open')
export const Paperclip = animated(PaperclipBase, 'paperclip')
export const Pause = animated(PauseBase, 'pause')
export const Pencil = animated(PencilBase, 'pencil')
export const Pin = animated(PinBase, 'pin')
export const PinOff = animated(PinOffBase, 'pin-off')
export const Play = animated(PlayBase, 'play')
export const Plus = animated(PlusBase, 'plus')
export const RefreshCw = animated(RefreshCwBase, 'refresh-cw')
export const RotateCcw = animated(RotateCcwBase, 'rotate-ccw')
export const RotateCw = animated(RotateCwBase, 'rotate-cw')
export const Route = animated(RouteBase, 'route')
export const Save = animated(SaveBase, 'save')
export const Scissors = animated(ScissorsBase, 'scissors')
export const Search = animated(SearchBase, 'search')
export const Send = animated(SendBase, 'send')
export const Settings = animated(SettingsBase, 'settings')
export const ShieldCheck = animated(ShieldCheckBase, 'shield-check')
export const SlidersHorizontal = animated(SlidersHorizontalBase, 'sliders-horizontal')
export const Sparkles = animated(SparklesBase, 'sparkles')
export const Sun = animated(SunBase, 'sun')
export const Tag = animated(TagBase, 'tag')
export const Terminal = animated(TerminalBase, 'terminal')
export const Trash2 = animated(Trash2Base, 'trash-2')
export const TriangleAlert = animated(TriangleAlertBase, 'triangle-alert')
export const Undo2 = animated(Undo2Base, 'undo-2')
export const Upload = animated(UploadBase, 'upload')
export const Users = animated(UsersBase, 'users')
export const WandSparkles = animated(WandSparklesBase, 'wand-sparkles')
export const Wifi = animated(WifiBase, 'wifi')
export const WifiOff = animated(WifiOffBase, 'wifi-off')
export const X = animated(XBase, 'x')
export const Zap = animated(ZapBase, 'zap')


export const AlertCircle = CircleAlert
export const AlertTriangle = TriangleAlert
export const CheckCircle2 = CircleCheckBig
export const Loader2 = LoaderCircle
export const MoreHorizontal = Ellipsis
export const XCircle = CircleX

