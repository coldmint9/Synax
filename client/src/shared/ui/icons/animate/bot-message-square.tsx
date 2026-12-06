'use client';

import { motion, type Variants } from 'motion/react';
import type { IconProps } from '@animate-ui/react/icons';
import { createAnimatedIcon } from './create-animated-icon';
import { blinkEye, moveEyes, rockMessage } from './glyph-motion';

type BotMessageSquareProps = IconProps<keyof typeof animations>;

const animations = {
  default: {
    group: rockMessage(),
    path1: {},
    path2: {},
    path3: {},
    path4: blinkEye(),
    path5: {},
    path6: {},
  } satisfies Record<string, Variants>,
  'look-at': {
    group: {},
    path1: {},
    path2: {},
    path3: {},
    path4: moveEyes(),
    path5: moveEyes(),
    path6: {},
  } satisfies Record<string, Variants>,
  blink: {
    group: {},
    path1: {},
    path2: {},
    path3: {},
    path4: blinkEye(),
    path5: blinkEye(),
    path6: {},
  } satisfies Record<string, Variants>,
  wink: {
    group: {},
    path1: {},
    path2: {},
    path3: {},
    path4: {},
    path5: blinkEye(),
    path6: {},
  } satisfies Record<string, Variants>,
} as const;

const BotMessageSquare = createAnimatedIcon('BotMessageSquare', animations, (variants, playback) => (
  <motion.g variants={variants.group} {...playback}>
    <motion.path
      d="M12 6V2H8"
      variants={variants.path1}
      {...playback}
    />
    <motion.path
      d="m8 18-4 4V8a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2Z"
      variants={variants.path2}
      {...playback}
    />
    <motion.path
      d="M2 12h2"
      variants={variants.path3}
      {...playback}
    />
    <motion.path
      d="M9 11v2"
      variants={variants.path4}
      {...playback}
    />
    <motion.path
      d="M15 11v2"
      variants={variants.path5}
      {...playback}
    />
    <motion.path
      d="M20 12h2"
      variants={variants.path6}
      {...playback}
    />
  </motion.g>
));

export {
  animations,
  BotMessageSquare,
  BotMessageSquare as BotMessageSquareIcon,
  type BotMessageSquareProps,
  type BotMessageSquareProps as BotMessageSquareIconProps,
};
