'use client';

import type { Variants } from 'motion/react';
import type { IconProps } from '@animate-ui/react/icons';
import { createPathIcon } from './create-animated-icon';
import { returnVertically, slideVertically } from './glyph-motion';

type LayersProps = IconProps<keyof typeof animations>;

const animations = {
  default: {
    path1: slideVertically(5),
    path2: {},
    path3: slideVertically(-5),
  } satisfies Record<string, Variants>,
  'default-loop': {
    path1: returnVertically(5),
    path2: {},
    path3: returnVertically(-5),
  } satisfies Record<string, Variants>,
} as const;

const Layers = createPathIcon('Layers', animations, {
  path1: 'M12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83z',
  path2: 'M2 12a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 12',
  path3: 'M2 17a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 17',
});

export {
  animations,
  Layers,
  Layers as LayersIcon,
  type LayersProps,
  type LayersProps as LayersIconProps,
};
