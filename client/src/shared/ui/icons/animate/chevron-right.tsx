'use client';

import type { IconProps } from '@animate-ui/react/icons';
import { createChevronIcon } from './directional';

const { Icon: ChevronRight, animations } = createChevronIcon('ChevronRight', 'right', 'm9 18 6-6-6-6');
type ChevronRightProps = IconProps<keyof typeof animations>;

export {
  animations,
  ChevronRight,
  ChevronRight as ChevronRightIcon,
  type ChevronRightProps,
  type ChevronRightProps as ChevronRightIconProps,
};
