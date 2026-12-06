import { Menu as HeadlessMenu, MenuButton as HeadlessButton, MenuItem as HeadlessItem, MenuItems as HeadlessItems, type MenuButtonProps, type MenuItemsProps, type MenuProps } from '@headlessui/react';
import clsx from 'clsx';
import { motion } from 'motion/react';
import { forwardRef, useRef, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { useAnchoredPanelMotion } from './anchoredMotion';
import { ItemHighlight, ItemHighlightScope } from './itemHighlight';

export function Menu({ className, ...props }: Omit<MenuProps<'div'>, 'as' | 'className'> & { className?: string }) {
  return <HeadlessMenu {...props} as="div" className={clsx('ui-menu relative inline-flex min-w-0', className)} />;
}
export const MenuButton = forwardRef<HTMLButtonElement, Omit<MenuButtonProps<'button'>, 'as' | 'className'> & { className?: string }>(function MenuButton({ className, ...props }, ref) {
  return <HeadlessButton {...props} ref={ref} className={clsx('ui-menu-trigger inline-flex min-w-0 items-center justify-center gap-1.5 rounded-lg outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:opacity-40', className)} />;
});
export const MenuItems = forwardRef<HTMLDivElement, Omit<MenuItemsProps<'div'>, 'as' | 'className' | 'children'> & { className?: string; children?: ReactNode }>(function MenuItems({ className, children, anchor = { to: 'bottom end', gap: 8, padding: 8 }, ...props }, ref) {
  const entrance = useAnchoredPanelMotion({ side: 'bottom', align: 'end' });
  
  return (
    <HeadlessItems {...props} ref={ref} anchor={anchor} portal className="ui-menu-items-shell z-[1200] outline-none">
      <motion.div {...entrance} className={clsx('ui-menu-items min-w-44 max-w-[calc(100vw-16px)] rounded-xl border border-border bg-card p-1.5 text-xs text-card-foreground shadow-lg', className)}>
        <ItemHighlightScope>{children}</ItemHighlightScope>
      </motion.div>
    </HeadlessItems>
  );
});
export function MenuAction({ className, danger = false, disabled, children, ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { danger?: boolean }) {
  return (
    <HeadlessItem
      {...props}
      as="button"
      type="button"
      disabled={disabled}
      className={clsx('ui-menu-action relative flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left data-disabled:cursor-not-allowed data-disabled:opacity-40', danger ? 'text-destructive' : 'text-foreground', className)}
    >
      {({ focus }) => (
        <>
          <ItemHighlight active={focus} className={danger ? 'bg-destructive/10' : 'bg-muted'} />
          <span className="relative z-10 inline-flex w-full items-center gap-2">{children}</span>
        </>
      )}
    </HeadlessItem>
  );
}

export function MenuOpenObserver({ open, onOpen }: { open: boolean; onOpen?: () => void }) {
  const reported = useRef(false);
  
  
  
  return (
    <span
      hidden
      ref={(node) => {
        if (!node || open === reported.current) return;
        reported.current = open;
        if (open) onOpen?.();
      }}
    />
  );
}
