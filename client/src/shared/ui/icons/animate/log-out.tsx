'use client';

import { motion, type Variants } from 'motion/react';
import type { IconProps } from '@animate-ui/react/icons';
import { createAnimatedIcon } from './create-animated-icon';

type LogOutProps = IconProps<keyof typeof animations>;

const animations = {
  default: {
    group: {
      initial: {
        x: 0,
        transition: { duration: 0.3, ease: 'easeInOut' },
      },
      animate: {
        x: 2,
        transition: { duration: 0.3, ease: 'easeInOut' },
      },
    },
    path1: {},
    path2: {},
    path3: {},
  } satisfies Record<string, Variants>,
  'default-loop': {
    group: {
      initial: {
        x: 0,
      },
      animate: {
        x: [0, 2, 0],
        transition: { duration: 0.6, ease: 'easeInOut' },
      },
    },
    path1: {},
    path2: {},
    path3: {},
  } satisfies Record<string, Variants>,
} as const;

const LogOut = createAnimatedIcon('LogOut', animations, (variants, playback) => (
  <>
    <motion.g variants={variants.group} {...playback}>
      <motion.path
        d="m16 17 5-5-5-5"
        variants={variants.path1}
        {...playback}
      />
      <motion.path
        d="M21 12H9"
        variants={variants.path2}
        {...playback}
      />
    </motion.g>
    <motion.path
      d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"
      variants={variants.path3}
      {...playback}
    />
  </>
));

export {
  animations,
  LogOut,
  LogOut as LogOutIcon,
  type LogOutProps,
  type LogOutProps as LogOutIconProps,
};
