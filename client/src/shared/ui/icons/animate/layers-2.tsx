'use client';

import type { Variants } from 'motion/react';
import type { IconProps } from '@animate-ui/react/icons';
import { createPathIcon } from './create-animated-icon';
import { returnVertically, slideVertically } from './glyph-motion';

type Layers2Props = IconProps<keyof typeof animations>;

const animations = {
  default: {
    path1: slideVertically(4),
    path2: slideVertically(-4),
  } satisfies Record<string, Variants>,
  'default-loop': {
    path1: returnVertically(4),
    path2: returnVertically(-4),
  } satisfies Record<string, Variants>,
} as const;

const Layers2 = createPathIcon('Layers2', animations, {
  path1: 'M13 13.74a2 2 0 0 1-2 0L2.5 8.87a1 1 0 0 1 0-1.74L11 2.26a2 2 0 0 1 2 0l8.5 4.87a1 1 0 0 1 0 1.74z',
  path2: 'm20 14.285 1.5.845a1 1 0 0 1 0 1.74L13 21.74a2 2 0 0 1-2 0l-8.5-4.87a1 1 0 0 1 0-1.74l1.5-.845',
});

export {
  animations,
  Layers2,
  Layers2 as Layers2Icon,
  type Layers2Props,
  type Layers2Props as Layers2IconProps,
};
