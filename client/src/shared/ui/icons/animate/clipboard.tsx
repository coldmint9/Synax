'use client';

import { motion, type Variants } from 'motion/react';
import type { IconProps } from '@animate-ui/react/icons';
import { createAnimatedIcon } from './create-animated-icon';
import { showCheck } from './glyph-motion';

type ClipboardProps = IconProps<keyof typeof animations>;

const animations = {
  default: {
    rect: {},
    path1: {},
    path2: showCheck(),
  } satisfies Record<string, Variants>,
  'default-return': {
    rect: {},
    path1: {},
    path2: {
      initial: {
        pathLength: 0,
        pathOffset: 0,
        opacity: 0,
        scale: 0,
      },
      animate: {
        pathLength: [0, 1, 1, 1],
        pathOffset: [0, 0, 0, 1],
        opacity: [0, 1, 1, 0],
        scale: [1.1, 1, 1, 1],
        transition: {
          duration: 1.8,
          ease: 'easeInOut',
          times: [0, 0.3, 0.7, 1],
        },
      },
    },
  } satisfies Record<string, Variants>,
} as const;

const Clipboard = createAnimatedIcon('Clipboard', animations, (variants, playback) => (
  <>
    <motion.rect
      width="8"
      height="4"
      x="8"
      y="2"
      rx="1"
      ry="1"
      variants={variants.rect}
      {...playback}
    />
    <motion.path
      d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"
      variants={variants.path1}
      {...playback}
    />
    <motion.path
      d="m9 14 2 2 4-4"
      variants={variants.path2}
      {...playback}
    />
  </>
));

export {
  animations,
  Clipboard,
  Clipboard as ClipboardIcon,
  type ClipboardProps,
  type ClipboardProps as ClipboardIconProps,
};
