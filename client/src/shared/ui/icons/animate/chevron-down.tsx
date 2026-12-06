'use client';

import type { IconProps } from '@animate-ui/react/icons';
import { createChevronIcon } from './directional';

const { Icon: ChevronDown, animations } = createChevronIcon('ChevronDown', 'down', 'm6 9 6 6 6-6');
type ChevronDownProps = IconProps<keyof typeof animations>;

export {
  animations,
  ChevronDown,
  ChevronDown as ChevronDownIcon,
  type ChevronDownProps,
  type ChevronDownProps as ChevronDownIconProps,
};
