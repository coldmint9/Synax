'use client';

import { motion, type Variants } from 'motion/react';
import type { IconProps } from '@animate-ui/react/icons';
import { createAnimatedIcon } from './create-animated-icon';

type FileXProps = IconProps<keyof typeof animations>;

const animations = {
  default: {
    x: {
      initial: { rotate: 0 },
      animate: { rotate: 90, transition: { duration: 0.5, ease: 'easeInOut' } },
    },
  } satisfies Record<string, Variants>,
} as const;

const FileX = createAnimatedIcon('FileX', animations, (variants, playback) => (
  <>
    <path d="M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z" />
    <path d="M14 2v5a1 1 0 0 0 1 1h5" />
    <motion.g variants={variants.x} {...playback}>
      <path d="m14.5 12.5-5 5" />
      <path d="m9.5 12.5 5 5" />
    </motion.g>
  </>
));

export {
  animations,
  FileX,
  FileX as FileXIcon,
  type FileXProps,
  type FileXProps as FileXIconProps,
};
