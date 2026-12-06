'use client';

import type { Variants } from 'motion/react';
import type { IconProps } from '@animate-ui/react/icons';
import { createPathIcon } from './create-animated-icon';
import { springRotation } from './glyph-motion';

type RotateCcwProps = IconProps<keyof typeof animations>;

const animations = {
  default: {
    group: springRotation(-45, 150, 25),
    path1: {},
    path2: {},
  } satisfies Record<string, Variants>,
  rotate: {
    group: springRotation(-360, 150, 25),
    path1: {},
    path2: {},
  } satisfies Record<string, Variants>,
} as const;

const RotateCcw = createPathIcon('RotateCcw', animations, {
  path1: 'M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8',
  path2: 'M3 3v5h5',
}, 'group');

export {
  animations,
  RotateCcw,
  RotateCcw as RotateCcwIcon,
  type RotateCcwProps,
  type RotateCcwProps as RotateCcwIconProps,
};
