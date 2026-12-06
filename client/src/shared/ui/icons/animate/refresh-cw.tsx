'use client';

import type { Variants } from 'motion/react';
import type { IconProps } from '@animate-ui/react/icons';
import { createPathIcon } from './create-animated-icon';
import { springRotation } from './glyph-motion';

type RefreshCwProps = IconProps<keyof typeof animations>;

const animations = {
  default: {
    group: springRotation(45, 150, 25),
    path1: {},
    path2: {},
    path3: {},
    path4: {},
  } satisfies Record<string, Variants>,
  rotate: {
    group: springRotation(360, 100, 25),
    path1: {},
    path2: {},
    path3: {},
    path4: {},
  } satisfies Record<string, Variants>,
} as const;

const RefreshCw = createPathIcon('RefreshCw', animations, {
  path1: 'M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8',
  path2: 'M21 3v5h-5',
  path3: 'M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16',
  path4: 'M8 16H3v5',
}, 'group');

export {
  animations,
  RefreshCw,
  RefreshCw as RefreshCwIcon,
  type RefreshCwProps,
  type RefreshCwProps as RefreshCwIconProps,
};
