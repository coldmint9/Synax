'use client';

import { motion, type Variants } from 'motion/react';
import type { IconProps } from '@animate-ui/react/icons';
import { createAnimatedIcon } from './create-animated-icon';
import { blinkEye, moveEyes } from './glyph-motion';

type BotProps = IconProps<keyof typeof animations>;

const animations = {
  default: {
    path1: {},
    rect: {},
    path2: {},
    path3: {},
    path4: moveEyes(),
    path5: moveEyes(),
  } satisfies Record<string, Variants>,
  blink: {
    path1: {},
    rect: {},
    path2: {},
    path3: {},
    path4: blinkEye(),
    path5: blinkEye(),
  } satisfies Record<string, Variants>,
  wink: {
    path1: {},
    rect: {},
    path2: {},
    path3: {},
    path4: blinkEye(),
    path5: {},
  } satisfies Record<string, Variants>,
} as const;

const Bot = createAnimatedIcon('Bot', animations, (variants, playback) => (
  <>
    <motion.path
      d="M12 8V4H8"
      variants={variants.path1}
      {...playback}
    />
    <motion.rect
      width={16}
      height={12}
      x={4}
      y={8}
      rx={2}
      variants={variants.rect}
      {...playback}
    />
    <motion.path
      d="M2 14h2"
      variants={variants.path2}
      {...playback}
    />
    <motion.path
      d="M20 14h2"
      variants={variants.path3}
      {...playback}
    />
    <motion.path
      d="M15 13v2"
      variants={variants.path4}
      {...playback}
    />
    <motion.path
      d="M9 13v2"
      variants={variants.path5}
      {...playback}
    />
  </>
));

export {
  animations,
  Bot,
  Bot as BotIcon,
  type BotProps,
  type BotProps as BotIconProps,
};
