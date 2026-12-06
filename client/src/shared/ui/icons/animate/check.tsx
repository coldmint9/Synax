'use client';

import type { Variants } from 'motion/react';
import type { IconProps } from '@animate-ui/react/icons';
import { createPathIcon } from './create-animated-icon';
import { drawCheck } from './glyph-motion';

type CheckProps = IconProps<keyof typeof animations>;

const animations = {
  default: {
    path: drawCheck(),
  } satisfies Record<string, Variants>,
} as const;

const Check = createPathIcon('Check', animations, {
  path: 'm4 12 5 5L20 6',
}, 'controls');

export {
  animations,
  Check,
  Check as CheckIcon,
  type CheckProps,
  type CheckProps as CheckIconProps,
};
