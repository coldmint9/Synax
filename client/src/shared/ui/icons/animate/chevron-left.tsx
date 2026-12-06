'use client';

import type { IconProps } from '@animate-ui/react/icons';
import { createChevronIcon } from './directional';

const { Icon: ChevronLeft, animations } = createChevronIcon('ChevronLeft', 'left', 'm15 18-6-6 6-6');
type ChevronLeftProps = IconProps<keyof typeof animations>;

export {
  animations,
  ChevronLeft,
  ChevronLeft as ChevronLeftIcon,
  type ChevronLeftProps,
  type ChevronLeftProps as ChevronLeftIconProps,
};
