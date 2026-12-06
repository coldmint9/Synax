'use client';

import { motion, type Variants } from 'motion/react';
import type { IconProps } from '@animate-ui/react/icons';
import { createAnimatedIcon } from './create-animated-icon';

type PencilProps = IconProps<keyof typeof animations>;

const animations = {
  default: {
    pencil: {
      initial: { x: 0, y: 0 },
      animate: {
        x: [0, -1, 0.5, -1, 0.5, 0],
        y: [0, 1, -0.5, 1, -0.5, 0],
        transition: { duration: 0.8, ease: 'easeInOut' },
      },
    },
    path1: {},
    path2: {},
  } satisfies Record<string, Variants>,
} as const;

const Pencil = createAnimatedIcon('Pencil', animations, (variants, playback) => (
  <motion.g variants={variants.pencil} {...playback}>
    <motion.path
      d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z"
      variants={variants.path1}
      {...playback}
    />
    <motion.path
      d="m15 5 4 4"
      variants={variants.path2}
      {...playback}
    />
  </motion.g>
));

export {
  animations,
  Pencil,
  Pencil as PencilIcon,
  type PencilProps,
  type PencilProps as PencilIconProps,
};
