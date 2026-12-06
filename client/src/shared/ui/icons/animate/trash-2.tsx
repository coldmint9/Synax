'use client';

import { motion, type Variants } from 'motion/react';
import type { IconProps } from '@animate-ui/react/icons';
import { createAnimatedIcon } from './create-animated-icon';
import { slideVertically } from './glyph-motion';

type Trash2Props = IconProps<keyof typeof animations>;

const animations = {
  default: {
    group: slideVertically(-1),
    path1: {},
    path2: {},
    path3: {
      initial: {
        y: 0,
        d: 'M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6',
      },
      animate: {
        y: 1,
        d: 'M19 8v12c0 1-1 2-2 2H7c-1 0-2-1-2-2V8',
        transition: {
          duration: 0.3,
          ease: 'easeInOut',
        },
      },
    },
    line1: slideVertically(1),
    line2: slideVertically(1),
  } satisfies Record<string, Variants>,
} as const;

const Trash2 = createAnimatedIcon('Trash2', animations, (variants, playback) => (
  <>
    <motion.g variants={variants.group} {...playback}>
      <motion.path
        d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"
        variants={variants.path1}
        {...playback}
      />
      <motion.path
        d="M3 6h18"
        variants={variants.path2}
        {...playback}
      />
    </motion.g>
    <motion.path
      d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"
      variants={variants.path3}
      {...playback}
    />
    <motion.line
      x1={10}
      x2={10}
      y1={11}
      y2={17}
      variants={variants.line1}
      {...playback}
    />
    <motion.line
      x1={14}
      x2={14}
      y1={11}
      y2={17}
      variants={variants.line2}
      {...playback}
    />
  </>
));

export {
  animations,
  Trash2,
  Trash2 as Trash2Icon,
  type Trash2Props,
  type Trash2Props as Trash2IconProps,
};
