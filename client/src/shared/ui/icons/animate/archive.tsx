'use client';

import { motion, type Variants } from 'motion/react';
import type { IconProps } from '@animate-ui/react/icons';
import { createAnimatedIcon } from './create-animated-icon';

type ArchiveProps = IconProps<keyof typeof animations>;

const animations = {
  default: {
    lid: {
      initial: {
        y: 0,
        rotate: 0,
        transformOrigin: '2px 5.5px',
        transition: { duration: 0.15 },
      },
      animate: {
        y: [0, -1, 0],
        rotate: [0, -2, 0],
        transformOrigin: '2px 5.5px',
        transition: { duration: 0.5, times: [0, 0.4, 1], ease: 'easeInOut' },
      },
    },
    body: {},
    handle: {},
  } satisfies Record<string, Variants>,
} as const;

const Archive = createAnimatedIcon('Archive', animations, (variants, playback) => (
  <>
    <motion.rect
      width="20"
      height="5"
      x="2"
      y="3"
      rx="1"
      variants={variants.lid}
      {...playback}
      style={{ transformBox: 'view-box' }}
    />
    <motion.path
      d="M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8"
      variants={variants.body}
      {...playback}
    />
    <motion.path
      d="M10 12h4"
      variants={variants.handle}
      {...playback}
    />
  </>
));

export {
  animations,
  Archive,
  Archive as ArchiveIcon,
  type ArchiveProps,
  type ArchiveProps as ArchiveIconProps,
};
