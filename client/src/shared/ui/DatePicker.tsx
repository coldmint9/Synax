import { Portal } from '@headlessui/react';
import {
  autoUpdate,
  flip,
  offset,
  shift,
  useDismiss,
  useFloating,
  useInteractions,
} from '@floating-ui/react';
import { CalendarDays, ChevronLeft, ChevronRight } from '@/shared/ui/icons';
import { motion } from 'motion/react';
import { scale, spring, useTempoTransition } from '../design/animateMotion';
import { usePositionedVisibility } from './ui/anchoredMotion';
import {
  useCallback,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from 'react';
import {
  addIsoDays,
  addIsoMonths,
  dayLabel,
  fromIsoDay,
  isIsoDay,
  monthGrid,
  monthLabel,
  startOfMonthIso,
  todayIsoDay,
  weekdayIndex,
} from '@/shared/lib/calendarDate';
import './datePicker.css';

const WEEKDAYS = ['一', '二', '三', '四', '五', '六', '日'];

export type DatePickerProps = {
  
  value: string;
  onChange: (value: string) => void;
  'aria-label'?: string;
  placeholder?: string;
  
  min?: string;
  max?: string;
  disabled?: boolean;
  clearable?: boolean;
  className?: string;
};

function triggerClassName(className?: string) {
  return className ? `yf-datepicker ${className}` : 'yf-datepicker';
}







export function DatePicker({
  value,
  onChange,
  'aria-label': ariaLabel,
  placeholder = '选择日期',
  min,
  max,
  disabled = false,
  clearable = true,
  className,
}: DatePickerProps) {
  const today = useMemo(() => todayIsoDay(), []);
  const selected = isIsoDay(value) ? value : '';
  const [open, setOpen] = useState(false);
  const [view, setView] = useState(() => startOfMonthIso(selected || today));
  const [focused, setFocused] = useState(selected || today);
  const [slide, setSlide] = useState<'prev' | 'next' | 'none'>('none');
  const focusIntent = useRef<string | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const pop = useTempoTransition(spring.pop);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const panelId = useId();

  const { refs, floatingStyles, context, placement, isPositioned } = useFloating({
    open,
    onOpenChange: next => {
      setOpen(next);
      if (!next) focusIntent.current = null;
    },
    placement: 'bottom-start',
    middleware: [
      offset(6),
      flip({ padding: 8 }),
      shift({ padding: 8, crossAxis: true }),
    ],
    whileElementsMounted: autoUpdate,
  });
  
  const panelVisible = usePositionedVisibility(isPositioned, open);
  const dismiss = useDismiss(context, { escapeKey: false, outsidePressEvent: 'mousedown' });
  const { getReferenceProps, getFloatingProps } = useInteractions([dismiss]);

  const blocked = useCallback(
    (iso: string) => Boolean((min && iso < min) || (max && iso > max)),
    [min, max],
  );

  
  
  
  const focusFocusedDay = useCallback((node: HTMLDivElement | null) => {
    if (!node) return;
    const intent = focusIntent.current;
    if (!intent) return;
    const day = node.querySelector<HTMLButtonElement>(`[data-day="${intent}"]`);
    if (!day) return;
    focusIntent.current = null;
    day.focus();
  }, [focused, view]);

  const openPanel = () => {
    if (disabled) return;
    const anchor = selected || today;
    focusIntent.current = anchor;
    setView(startOfMonthIso(anchor));
    setFocused(anchor);
    setSlide('none');
    setOpen(true);
  };

  const closePanel = (restoreFocus: boolean) => {
    setOpen(false);
    if (restoreFocus) triggerRef.current?.focus();
  };

  const commit = (iso: string) => {
    if (blocked(iso)) return;
    onChange(iso);
    closePanel(true);
  };

  const stepMonth = (delta: number) => {
    setView(current => addIsoMonths(current, delta));
    setSlide(delta < 0 ? 'prev' : 'next');
  };

  const moveFocus = (target: string) => {
    focusIntent.current = target;
    setFocused(target);
    const targetMonth = startOfMonthIso(target);
    if (targetMonth !== view) {
      setView(targetMonth);
      setSlide(target < view ? 'prev' : 'next');
    }
  };

  const onGridKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const target =
      event.key === 'ArrowLeft' ? addIsoDays(focused, -1)
      : event.key === 'ArrowRight' ? addIsoDays(focused, 1)
      : event.key === 'ArrowUp' ? addIsoDays(focused, -7)
      : event.key === 'ArrowDown' ? addIsoDays(focused, 7)
      : event.key === 'Home' ? addIsoDays(focused, -weekdayIndex(focused))
      : event.key === 'End' ? addIsoDays(focused, 6 - weekdayIndex(focused))
      : event.key === 'PageUp' ? addIsoMonths(focused, -1)
      : event.key === 'PageDown' ? addIsoMonths(focused, 1)
      : null;
    if (!target) return;
    event.preventDefault();
    moveFocus(target);
  };

  const onPanelKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    closePanel(true);
  };

  const days = useMemo(() => monthGrid(view), [view]);
  const viewMonth = view.slice(0, 7);

  return <span className={triggerClassName(className)}>
    <button
      {...getReferenceProps({
        onClick: () => (open ? closePanel(false) : openPanel()),
        onKeyDown: event => {
          if (event.key === 'ArrowDown' && !open) {
            event.preventDefault();
            openPanel();
          }
        },
      })}
      ref={node => { refs.setReference(node); triggerRef.current = node; }}
      type="button"
      className="yf-datepicker__trigger"
      data-open={open ? 'true' : undefined}
      aria-label={ariaLabel}
      aria-haspopup="dialog"
      aria-expanded={open}
      aria-controls={open ? panelId : undefined}
      disabled={disabled}
    >
      <CalendarDays className="yf-datepicker__icon" size={12} aria-hidden="true" />
      <span className={selected ? 'yf-datepicker__value' : 'yf-datepicker__value is-empty'}>
        {selected || placeholder}
      </span>
    </button>

    {open ? <Portal>
      {
}
      <div
        {...getFloatingProps()}
        ref={refs.setFloating}
        className="yf-datepicker__anchor"
        style={{ ...floatingStyles, visibility: panelVisible ? undefined : 'hidden' }}
      >
        <motion.div
          ref={panelRef}
          id={panelId}
          role="dialog"
          aria-label={ariaLabel ? `${ariaLabel}日历` : '选择日期'}
          className="yf-datepicker__panel"
          data-side={placement.split('-')[0]}
          style={{ transformOrigin: placement.startsWith('top') ? 'bottom left' : 'top left' }}
          onKeyDown={onPanelKeyDown}
          initial={{ opacity: 0, scale: scale.popover }}
          animate={{ opacity: 1, scale: 1, transition: pop }}
        >
          <div className="yf-datepicker__header">
            <button type="button" className="yf-datepicker__nav" aria-label="上个月" onClick={() => stepMonth(-1)}>
              <ChevronLeft size={14} aria-hidden="true" />
            </button>
            <span className="yf-datepicker__month" aria-live="polite">{monthLabel(view)}</span>
            <button type="button" className="yf-datepicker__nav" aria-label="下个月" onClick={() => stepMonth(1)}>
              <ChevronRight size={14} aria-hidden="true" />
            </button>
          </div>

          <div className="yf-datepicker__weekdays" aria-hidden="true">
            {WEEKDAYS.map(day => <span key={day}>{day}</span>)}
          </div>

          <div
            key={`${view}:${slide}`}
            ref={focusFocusedDay}
            className="yf-datepicker__grid"
            data-shift={slide}
            role="group"
            aria-label={monthLabel(view)}
            onKeyDown={onGridKeyDown}
          >
            {days.map(iso => <button
              key={iso}
              type="button"
              data-day={iso}
              data-outside={iso.slice(0, 7) === viewMonth ? undefined : 'true'}
              data-selected={iso === selected ? 'true' : undefined}
              data-today={iso === today ? 'true' : undefined}
              className="yf-datepicker__day"
              tabIndex={iso === focused ? 0 : -1}
              aria-label={dayLabel(iso)}
              aria-current={iso === today ? 'date' : undefined}
              aria-pressed={iso === selected}
              disabled={blocked(iso)}
              onClick={() => commit(iso)}
            >{fromIsoDay(iso).getDate()}</button>)}
          </div>

          <div className="yf-datepicker__footer">
            <button type="button" className="yf-datepicker__quick" onClick={() => commit(today)} disabled={blocked(today)}>今天</button>
            {clearable && selected ? <button
              type="button"
              className="yf-datepicker__quick yf-datepicker__quick--clear"
              onClick={() => { onChange(''); closePanel(true); }}
            >清除</button> : null}
          </div>
        </motion.div>
      </div>
    </Portal> : null}
  </span>;
}
