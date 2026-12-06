'use client';

import { motion, type Variants } from 'motion/react';
import type { IconProps } from '@animate-ui/react/icons';
import { createAnimatedIcon } from './create-animated-icon';
import { drawCheck, showCheck } from './glyph-motion';

type ClipboardCheckProps = IconProps<keyof typeof animations>;

const animations = {
  default: {
    rect: {},
    path1: {},
    path2: drawCheck(),
  } satisfies Record<string, Variants>,
  check: {
    rect: {},
    path1: {},
    path2: showCheck(),
  } satisfies Record<string, Variants>,
} as const;

const ClipboardCheck = createAnimatedIcon('ClipboardCheck', animations, (variants, playback) => (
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
  ClipboardCheck,
  ClipboardCheck as ClipboardCheckIcon,
  type ClipboardCheckProps,
  type ClipboardCheckProps as ClipboardCheckIconProps,
};
