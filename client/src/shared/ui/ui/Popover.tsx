import { Popover as HeadlessPopover, PopoverButton as HeadlessButton, PopoverPanel as HeadlessPanel, type PopoverProps, type PopoverButtonProps, type PopoverPanelProps } from '@headlessui/react';
import clsx from 'clsx';
import { motion } from 'motion/react';
import { forwardRef, type ReactNode } from 'react';
import { POPOVER_MOTION, useAnchoredPanelMotion } from './anchoredMotion';

export function Popover({ className, ...props }: Omit<PopoverProps<'div'>, 'as' | 'className'> & { className?: string }) {
  return <HeadlessPopover {...props} as="div" className={clsx('relative inline-flex min-w-0', className)} />;
}
export const PopoverButton = forwardRef<HTMLButtonElement, Omit<PopoverButtonProps<'button'>, 'as' | 'className'> & { className?: string }>(function PopoverButton({ className, ...props }, ref) {
  return <HeadlessButton {...props} ref={ref} className={clsx('inline-flex items-center justify-center gap-1.5 rounded-lg outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring', className)} />;
});
export const PopoverPanel = forwardRef<HTMLDivElement, Omit<PopoverPanelProps<'div'>, 'as' | 'className' | 'children'> & { className?: string; children?: ReactNode }>(function PopoverPanel({ className, children, anchor = { to: 'bottom start', gap: 8, padding: 8 }, ...props }, ref) {
  const entrance = useAnchoredPanelMotion({ side: 'bottom', align: 'start', ...POPOVER_MOTION });
  
  const stacking = (className ?? '').split(/\s+/).filter(part => part.startsWith('z-') || part.startsWith('!z-')).join(' ');
  return (
    <HeadlessPanel {...props} ref={ref} anchor={anchor} portal data-slot="popover" className={clsx('ui-popover-shell pointer-events-auto outline-none', stacking || 'z-[1200]')}>
      <motion.div {...entrance} className={clsx('ui-popover max-w-[calc(100vw-16px)] rounded-xl border border-border bg-card p-3 text-card-foreground shadow-lg', className)}>
        {children}
      </motion.div>
    </HeadlessPanel>
  );
});
