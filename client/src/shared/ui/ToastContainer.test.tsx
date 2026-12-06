import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { useNotificationStore } from '../state/notificationStore'
import { ToastContainer } from './ToastContainer'

beforeEach(() => useNotificationStore.setState({ notifications: [], unreadCount: 0 }))


beforeAll(() => {
  if (Element.prototype.animate) return
  Object.defineProperty(Element.prototype, 'animate', {
    configurable: true,
    value: () => ({
      currentTime: 0,
      playState: 'finished',
      finished: Promise.resolve(),
      cancel: () => {},
      pause: () => {},
      play: () => {},
      finish: () => {},
    }),
  })
})

function viewport(): HTMLElement {
  const element = document.querySelector<HTMLElement>('[data-synax-toast="container"]')
  expect(element).not.toBeNull()
  return element as HTMLElement
}


async function findToast(message: string): Promise<HTMLElement> {
  return waitFor(() => {
    const text = within(viewport()).getByText(message)
    const item = text.closest<HTMLElement>('[data-synax-toast="item"]')
    expect(item).not.toBeNull()
    return item as HTMLElement
  })
}


function contentOf(item: HTMLElement): HTMLElement {
  const content = item.firstElementChild
  expect(content).not.toBeNull()
  return content as HTMLElement
}

it('renders the archive notice on the shared toast surface with inline actions', async () => {
  const undo = vi.fn()
  const view = vi.fn()
  useNotificationStore.getState().push({
    type: 'success', layout: 'archive', message: 'Archived chat', duration: 8000,
    actions: [{ label: 'View', onClick: view }, { label: 'Undo', variant: 'primary', onClick: undo }],
  })

  render(<ToastContainer />)
  const item = await findToast('Archived chat')
  const content = contentOf(item)

  
  expect(item).toHaveClass(
    'rounded-xl', 'bg-card', 'shadow-overlay',
    'border-black/10', 'dark:border-white/15',
  )
  expect(content).toHaveClass('flex', 'items-start', 'gap-2', 'px-3', 'py-2')
  expect(item.querySelector('[data-slot="toast-icon"]')).toHaveClass('text-success')
  expect(item.querySelector('[data-slot="toast-icon"] svg')).toHaveAttribute('width', '14')
  expect(item.querySelector('.rounded-md svg')).toHaveAttribute('width', '12')
  expect(viewport()).toHaveClass('w-[340px]')
  expect(within(content).getByRole('button', { name: 'View' })).toBeInTheDocument()
  expect(within(content).getByRole('button', { name: 'Undo' })).toHaveClass('text-[11px]', 'font-medium', 'text-success')

  await userEvent.setup().click(within(content).getByRole('button', { name: 'Undo' }))
  expect(undo).toHaveBeenCalledOnce()
  expect(useNotificationStore.getState().notifications[0].visible).toBe(false)
  await waitFor(() => expect(screen.queryByText('Archived chat')).not.toBeInTheDocument())
})

it('renders an opaque, dismissible toast without a countdown bar', async () => {
  useNotificationStore.setState({
    notifications: [{
      id: 'notice', type: 'info', message: 'Use the embedded job’s controls to stop this session.',
      timestamp: Date.now(), read: false, visible: true, duration: 5000,
    }],
    unreadCount: 1,
  })

  render(<ToastContainer />)
  const item = await findToast('Use the embedded job’s controls to stop this session.')

  expect(item).toHaveClass('bg-card', 'text-card-foreground')
  expect(item.querySelector('[data-slot="toast-icon"]')).toHaveClass('text-info')
  expect(item).toHaveClass('border-black/10', 'dark:border-white/15')
  expect(item).toHaveAttribute('data-synax-toast', 'item')
  expect(item.querySelector('[data-animate-ui-toast-progress-bar]')).toBeNull()

  
  const content = contentOf(item)
  const close = within(content).getByLabelText('关闭通知')
  await userEvent.setup().hover(content)
  await waitFor(() => expect(close).not.toHaveAttribute('aria-hidden', 'true'))
  await userEvent.setup().click(within(content).getByRole('button', { name: '关闭通知' }))
  expect(useNotificationStore.getState().notifications[0].visible).toBe(false)
  await waitFor(() => expect(
    screen.queryByText('Use the embedded job’s controls to stop this session.'),
  ).not.toBeInTheDocument())
})

it('keeps the technical detail as secondary copy under the headline', async () => {
  useNotificationStore.getState().push({
    type: 'error',
    message: '操作失败，请稍后重试',
    detail: 'Config API error 500: internal failure',
  })

  render(<ToastContainer />)
  const content = contentOf(await findToast('操作失败，请稍后重试'))

  expect(within(content).getByText('操作失败，请稍后重试')).toHaveClass('line-clamp-3')
  expect(within(content).getByText('Config API error 500: internal failure')).toHaveClass('line-clamp-2')
})

it('mirrors a store dismiss out of the stack', async () => {
  const id = useNotificationStore.getState().push({ type: 'info', message: 'dismiss me' })

  render(<ToastContainer />)
  await findToast('dismiss me')

  act(() => useNotificationStore.getState().dismiss(id))
  await waitFor(() => expect(screen.queryByText('dismiss me')).not.toBeInTheDocument())
})

it('updates a repeated notification in place instead of stacking another toast', async () => {
  useNotificationStore.getState().pushAggregated({ id: 'save', type: 'error', message: '保存失败', duration: 0 })

  render(<ToastContainer />)
  await findToast('保存失败')

  act(() => {
    useNotificationStore.getState().pushAggregated({ id: 'save', type: 'error', message: '保存失败', duration: 0 })
  })

  await findToast('保存失败 (×2)')
  expect(viewport().querySelectorAll('[data-synax-toast="item"]')).toHaveLength(1)
})

it('renders nothing for a silent push that only belongs to the notification centre', async () => {
  useNotificationStore.getState().push({ type: 'info', message: '仅记录', silent: true })

  render(<ToastContainer />)

  expect(viewport()).toBeEmptyDOMElement()
  expect(screen.queryByText('仅记录')).not.toBeInTheDocument()
})
