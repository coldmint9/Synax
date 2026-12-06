'use client';

import { motion, type Variants } from 'motion/react';
import type { IconProps } from '@animate-ui/react/icons';
import { createAnimatedIcon } from './create-animated-icon';

type SlidersHorizontalProps = IconProps<keyof typeof animations>;

const sliders = [
  { left: 10, right: 14, handle: 14, travel: -6, y: 5 },
  { left: 8, right: 12, handle: 8, travel: 8, y: 12 },
  { left: 12, right: 16, handle: 16, travel: -5, y: 19 },
];

const lines = sliders.flatMap(({ left, right, handle, travel, y }, row) => [
  {
    name: `line${row * 3 + 1}`,
    points: { x1: '3', y1: String(y), x2: String(left), y2: String(y) },
    moving: { x2: left },
    travel,
  },
  {
    name: `line${row * 3 + 2}`,
    points: { x1: String(handle), y1: String(y - 2), x2: String(handle), y2: String(y + 2) },
    moving: { x1: handle, x2: handle },
    travel,
  },
  {
    name: `line${row * 3 + 3}`,
    points: { x1: String(right), y1: String(y), x2: '21', y2: String(y) },
    moving: { x1: right },
    travel,
  },
]);

function slideLines(loop: boolean): Record<string, Variants> {
  return Object.fromEntries(lines.map(({ name, moving, travel }) => {
    const end = Object.fromEntries(Object.entries(moving).map(([axis, start]) => [
      axis, loop ? [start, start + travel, start] : start + travel,
    ]));
    return [name, {
      initial: { ...moving },
      animate: { ...end, transition: { ease: 'easeInOut', duration: loop ? 0.8 : 0.4 } },
    }];
  }));
}

const animations = { default: slideLines(false), 'default-loop': slideLines(true) };

const SlidersHorizontal = createAnimatedIcon('SlidersHorizontal', animations, (variants, playback) => (
  <>
    {lines.map(({ name, points }) => (
      <motion.line key={name} {...points} variants={variants[name]} {...playback} />
    ))}
  </>
));

export {
  animations,
  SlidersHorizontal,
  SlidersHorizontal as SlidersHorizontalIcon,
  type SlidersHorizontalProps,
  type SlidersHorizontalProps as SlidersHorizontalIconProps,
};
