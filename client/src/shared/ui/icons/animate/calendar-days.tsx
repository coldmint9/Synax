'use client';

import { motion, type Variants } from 'motion/react';
import type { IconProps } from '@animate-ui/react/icons';
import { createAnimatedIcon } from './create-animated-icon';

type CalendarDaysProps = IconProps<keyof typeof animations>;

function showDay(start: number, end: number) {
  return {
    initial: { opacity: 1 },
    animate: {
      opacity: [0, 0, 1],
      transition: { duration: 1, times: [0, start, end], ease: 'easeOut' },
    },
  } satisfies Variants;
}

const animations = {
  default: {
    day1: showDay(0.1, 0.18),
    day2: showDay(0.22, 0.3),
    day3: showDay(0.34, 0.42),
    day4: showDay(0.46, 0.54),
    day5: showDay(0.58, 0.66),
    day6: showDay(0.7, 0.78),
  } satisfies Record<string, Variants>,
} as const;

const CalendarDays = createAnimatedIcon('CalendarDays', animations, (variants, playback) => (
  <>
    <path d="M8 2v3" />
    <path d="M16 2v3" />
    <rect x={3} y={3} width={18} height={18} rx={2} />
    <path d="M3 9h18" />
    <motion.path
      d="M8 13h.01"
      variants={variants.day1}
      {...playback}
    />
    <motion.path
      d="M12 13h.01"
      variants={variants.day2}
      {...playback}
    />
    <motion.path
      d="M16 13h.01"
      variants={variants.day3}
      {...playback}
    />
    <motion.path
      d="M8 17h.01"
      variants={variants.day4}
      {...playback}
    />
    <motion.path
      d="M12 17h.01"
      variants={variants.day5}
      {...playback}
    />
    <motion.path
      d="M16 17h.01"
      variants={variants.day6}
      {...playback}
    />
  </>
));

export {
  animations,
  CalendarDays,
  CalendarDays as CalendarDaysIcon,
  type CalendarDaysProps,
  type CalendarDaysProps as CalendarDaysIconProps,
};
