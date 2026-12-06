'use client';

import { motion, type Variants } from 'motion/react';
import type { IconProps } from '@animate-ui/react/icons';
import { createAnimatedIcon } from './create-animated-icon';
import { revealListStroke } from './glyph-motion';

type ClipboardListProps = IconProps<keyof typeof animations>;

const animations = {
  default: {
    rect: {},
    path1: {},
    path2: revealListStroke(),
    path3: revealListStroke(0.2),
    path4: revealListStroke(0.5),
    path5: revealListStroke(0.7),
  } satisfies Record<string, Variants>,
} as const;

const ClipboardList = createAnimatedIcon('ClipboardList', animations, (variants, playback) => (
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
      d="M8 11h.01"
      variants={variants.path2}
      {...playback}
    />
    <motion.path
      d="M12 11h4"
      variants={variants.path3}
      {...playback}
    />
    <motion.path
      d="M8 16h.01"
      variants={variants.path4}
      {...playback}
    />
    <motion.path
      d="M12 16h4"
      variants={variants.path5}
      {...playback}
    />
  </>
));

export {
  animations,
  ClipboardList,
  ClipboardList as ClipboardListIcon,
  type ClipboardListProps,
  type ClipboardListProps as ClipboardListIconProps,
};
