'use client';

import type { Variants } from 'motion/react';
import type { IconProps } from '@animate-ui/react/icons';
import { createPathIcon } from './create-animated-icon';
import { springRotation } from './glyph-motion';

type RotateCwProps = IconProps<keyof typeof animations>;

const animations = {
  default: {
    group: {
      initial: { rotate: 0, transition: { duration: 0.8, ease: 'easeInOut' } },
      animate: {
        rotate: 360,
        transition: { duration: 0.8, ease: 'easeInOut' },
      },
    },
    path1: {},
    path2: {},
  } satisfies Record<string, Variants>,
  tilt: {
    group: springRotation(45, 150, 25),
    path1: {},
    path2: {},
  } satisfies Record<string, Variants>,
  rotate: {
    group: springRotation(360, 100, 25),
    path1: {},
    path2: {},
  } satisfies Record<string, Variants>,
} as const;

const RotateCw = createPathIcon('RotateCw', animations, {
  path1: 'M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8',
  path2: 'M21 3v5h-5',
}, 'group');

export {
  animations,
  RotateCw,
  RotateCw as RotateCwIcon,
  type RotateCwProps,
  type RotateCwProps as RotateCwIconProps,
};
