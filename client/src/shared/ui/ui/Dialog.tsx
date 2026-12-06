import { Description, Dialog as HeadlessDialog, DialogBackdrop, DialogPanel as HeadlessPanel, DialogTitle as HeadlessTitle, type DialogProps as HeadlessDialogProps } from '@headlessui/react';
import clsx from 'clsx';
import { AlertTriangle, X } from '@/shared/ui/icons';
import { motion } from 'motion/react';
import { createContext, forwardRef, useCallback, useContext, useState, type ComponentType, type ComponentProps, type HTMLAttributes, type ReactNode, type Ref } from 'react';
import { ReducedMotionConfig } from '../../design/animateMotion';
import { useModalBackdropMotion, useModalDismissDuration, useModalPanelMotion } from './ModalMotion';
import { CloseButton, type ButtonProps } from './Button';


const MotionPanel = HeadlessPanel as unknown as ComponentType<
  ComponentProps<typeof motion.div> & { ref?: Ref<HTMLDivElement>; as?: typeof motion.div }
>;

const MotionBackdrop = DialogBackdrop as unknown as ComponentType<
  ComponentProps<typeof motion.div> & { as?: typeof motion.div }
>;

export type DialogProps = Omit<HeadlessDialogProps<'div'>, 'as' | 'open' | 'onClose' | 'className' | 'children'> & {
  open: boolean;
  onClose: () => void;
  dismissible?: boolean;
  backdropClassName?: string;
  className?: string;
  children: ReactNode;
};
const Surface = createContext<'dialog' | 'drawer'>('dialog');

const Closing = createContext(false);


const EXIT_BUFFER_MS = 20;













function useDialogPresence(open: boolean, exitMs: number) {
  const instant = import.meta.env.MODE === 'test';
  const [visible, setVisible] = useState(open);
  const [exiting, setExiting] = useState(false);
  if (!instant) {
    if (open) {
      if (!visible) setVisible(true);
      if (exiting) setExiting(false);
    } else if (visible && !exiting) {
      setExiting(true);
    }
  }
  
  const present = instant ? open : visible || open;
  
  const closing = instant ? false : !open && (present || exiting);
  
  
  const exitingNow = !instant && !open && exiting && present;
  const viewportRef = useCallback(
    (node: HTMLDivElement | null) => {
      if (!node || !exitingNow) return undefined;
      const id = window.setTimeout(() => setVisible(false), exitMs);
      return () => window.clearTimeout(id);
    },
    [exitMs, exitingNow],
  );
  return { present, closing, viewportRef };
}
function DialogRoot({ open, onClose, dismissible = true, backdropClassName, className, children, surface = 'dialog', placement = 'right', ...props }: DialogProps & { surface?: 'dialog' | 'drawer'; placement?: 'left' | 'right' }) {
  
  const exitMs = useModalDismissDuration() + EXIT_BUFFER_MS;
  const { present, closing, viewportRef } = useDialogPresence(open, exitMs);
  const backdrop = useModalBackdropMotion(closing);
  return (
    <Closing.Provider value={closing}>
      <HeadlessDialog {...props} open={present} onClose={() => { if (dismissible || closing) onClose(); }} data-surface={surface} className={clsx('ui-dialog-root relative z-[1000]', className)}>
        <MotionBackdrop as={motion.div} {...backdrop} className={clsx('fixed inset-0 bg-black/35', backdropClassName)} />
        <div ref={viewportRef} className={clsx('ui-dialog-viewport fixed inset-0 flex min-h-0 overflow-y-auto overscroll-contain', surface === 'drawer' ? (placement === 'right' ? 'items-stretch justify-end' : 'items-stretch justify-start') : 'items-center justify-center p-3 sm:p-6')}>
          <Surface.Provider value={surface}>{children}</Surface.Provider>
        </div>
      </HeadlessDialog>
    </Closing.Provider>
  );
}
export function Dialog(props: DialogProps) { return <DialogRoot {...props} />; }
export function AlertDialog(props: Omit<DialogProps, 'role'>) { return <DialogRoot {...props} role="alertdialog" />; }
export function Drawer(props: Omit<DialogProps, 'role'> & { placement?: 'left' | 'right' }) { return <DialogRoot {...props} surface="drawer" />; }

const sizes = { sm: 'max-w-md', md: 'max-w-xl', lg: 'max-w-3xl' };
export function DialogContainer({ size = 'md', className, ...props }: HTMLAttributes<HTMLDivElement> & { size?: keyof typeof sizes }) {
  const surface = useContext(Surface);
  return <div {...props} className={clsx('ui-dialog-container flex min-w-0 w-full', sizes[size], surface === 'drawer' && 'h-full', className)} />;
}
export const DialogPanel = forwardRef<HTMLDivElement, HTMLAttributes<HTMLDivElement>>(function DialogPanel({ className, ...props }, ref) {
  const surface = useContext(Surface);
  const closing = useContext(Closing);
  const entrance = useModalPanelMotion(closing);
  return (
    <ReducedMotionConfig>
      <MotionPanel
        {...(props as unknown as ComponentProps<typeof motion.div>)}
        ref={ref}
        as={motion.div}
        {...entrance}
        className={clsx('ui-dialog-panel relative flex min-h-0 min-w-0 w-full flex-col gap-4 border border-border bg-card p-5 text-card-foreground shadow-xl outline-none', surface === 'drawer' ? 'h-full border-y-0' : 'max-h-[calc(100dvh-24px)] rounded-2xl sm:max-h-[calc(100dvh-48px)]', className)}
      />
    </ReducedMotionConfig>
  );
});
type DialogContentProps = ComponentProps<typeof DialogPanel> & {
  size?: keyof typeof sizes;
  containerClassName?: string;
};

export function DialogContent({ size, containerClassName, ...panel }: DialogContentProps) {
  return (
    <DialogContainer size={size} className={containerClassName}>
      <DialogPanel {...panel} />
    </DialogContainer>
  );
}

export function DialogTitle({ className, ...props }: HTMLAttributes<HTMLHeadingElement>) {
  return <HeadlessTitle {...props} as="h2" className={clsx('ui-dialog-title min-w-0 text-base font-semibold leading-snug', className)} />;
}
export function DialogDescription({ className, ...props }: HTMLAttributes<HTMLParagraphElement>) {
  return <Description {...props} as="p" className={clsx('text-sm text-muted-foreground', className)} />;
}
export function DialogHeader({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div {...props} className={clsx('ui-dialog-header flex shrink-0 flex-wrap items-center gap-3 pr-7', className)} />;
}
export function DialogBody({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div {...props} className={clsx('ui-dialog-body min-h-0 min-w-0 overflow-y-auto overscroll-contain text-sm', className)} />;
}
export function DialogFooter({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div {...props} className={clsx('ui-dialog-footer flex shrink-0 flex-wrap items-center justify-end gap-2', className)} />;
}
export function DialogIcon({ tone = 'default', className, children, ...props }: HTMLAttributes<HTMLSpanElement> & { tone?: 'default' | 'danger' }) {
  return <span {...props} aria-hidden="true" className={clsx('inline-flex size-9 shrink-0 items-center justify-center rounded-xl', tone === 'danger' ? 'bg-destructive/10 text-destructive' : 'bg-muted text-foreground', className)}>{children ?? (tone === 'danger' ? <AlertTriangle size={18} /> : null)}</span>;
}
export function DialogCloseButton({ className, 'aria-label': label = 'Close', ...props }: Omit<ButtonProps, 'children'>) {
  return <CloseButton {...props} iconOnly size="sm" variant="ghost" aria-label={label} className={clsx('absolute right-3 top-3', className)}><X size={15} aria-hidden="true" /></CloseButton>;
}
