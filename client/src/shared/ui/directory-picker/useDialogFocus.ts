import { useMemo, useRef } from 'react'
import { listen, type Cleanup } from '../../core/dom'

const focusableSelector = 'button:not(:disabled), input:not(:disabled):not([type="hidden"]), select:not(:disabled), textarea:not(:disabled), a[href], [tabindex]:not([tabindex="-1"])'

interface DialogBinding {
  previousFocus: HTMLElement | null
  onClose: () => void
  paused: boolean
  
  closing: boolean
  stopListening: Cleanup | null
}





export type DialogFocusRef = ((node: HTMLDivElement | null) => Cleanup | undefined) & {
  readonly current: HTMLDivElement | null
}

function restoreFocus(binding: DialogBinding) {
  const previous = binding.previousFocus
  if (previous?.isConnected && !previous.closest('[inert]')) previous.focus()
}

function onDialogKeyDown(binding: DialogBinding, dialog: HTMLDivElement, event: KeyboardEvent) {
  if (event.defaultPrevented) return
  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    binding.closing = true
    binding.onClose()
    return
  }
  if (event.key !== 'Tab') return
  const controls = Array.from(dialog.querySelectorAll<HTMLElement>(focusableSelector))
    .filter(element => element.tabIndex >= 0 && !element.closest('[hidden], [inert], [aria-hidden="true"]'))
  const first = controls[0]
  const last = controls[controls.length - 1]
  if (!first || !dialog.contains(document.activeElement) || document.activeElement === dialog) {
    event.preventDefault()
    ;(event.shiftKey ? last ?? dialog : first ?? dialog).focus()
  } else if (event.shiftKey && document.activeElement === first) {
    event.preventDefault()
    last.focus()
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault()
    first.focus()
  }
}











export function useDialogFocus(onClose: () => void, paused = false): DialogFocusRef {
  const dialogRef = useRef<HTMLDivElement | null>(null)
  const bindings = useRef(new WeakMap<HTMLDivElement, DialogBinding>())

  return useMemo(() => {
    const attach = (node: HTMLDivElement | null) => {
      if (!node) return undefined
      dialogRef.current = node
      let binding = bindings.current.get(node)
      if (!binding) {
        const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
        binding = { previousFocus, onClose, paused, closing: false, stopListening: null }
        bindings.current.set(node, binding)
        const initialFocus = node.querySelector<HTMLElement>('[data-dialog-autofocus]')
          ?? node.querySelector<HTMLElement>(focusableSelector)
          ?? node
        initialFocus.focus()
      } else {
        binding.onClose = onClose
        binding.paused = paused
      }
      binding.stopListening?.()
      const bound = binding
      bound.stopListening = listen(document, 'keydown', event => {
        if (bound.paused) return
        onDialogKeyDown(bound, node, event)
      }) ?? null
      return () => {
        bound.stopListening?.()
        bound.stopListening = null
        if (dialogRef.current === node) dialogRef.current = null
        if (bound.closing) {
          bound.closing = false
          restoreFocus(bound)
          return
        }
        
        
        requestAnimationFrame(() => {
          if (!node.isConnected) restoreFocus(bound)
        })
      }
    }
    Object.defineProperty(attach, 'current', { get: () => dialogRef.current })
    return attach as DialogFocusRef
  }, [onClose, paused])
}
