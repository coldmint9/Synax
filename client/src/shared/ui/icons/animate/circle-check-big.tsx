'use client';

import type { Variants } from 'motion/react';
import type { IconProps } from '@animate-ui/react/icons';
import { createPathIcon } from './create-animated-icon';
import { drawCheck } from './glyph-motion';

type CircleCheckBigProps = IconProps<keyof typeof animations>;

const animations = {
  default: {
    path1: {},
    path2: drawCheck(),
  } satisfies Record<string, Variants>,
} as const;

const CircleCheckBig = createPathIcon('CircleCheckBig', animations, {
  path1: 'M21.801 10A10 10 0 1 1 17 3.335',
  path2: 'm9 11 3 3L22 4',
});

export {
  animations,
  CircleCheckBig,
  CircleCheckBig as CircleCheckBigIcon,
  type CircleCheckBigProps,
  type CircleCheckBigProps as CircleCheckBigIconProps,
};
