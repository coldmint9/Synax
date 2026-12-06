'use client';

import type { IconProps } from '@animate-ui/react/icons';
import { createChevronIcon } from './directional';

const { Icon: ChevronUp, animations } = createChevronIcon('ChevronUp', 'up', 'm18 15-6-6-6 6');
type ChevronUpProps = IconProps<keyof typeof animations>;

export {
  animations,
  ChevronUp,
  ChevronUp as ChevronUpIcon,
  type ChevronUpProps,
  type ChevronUpProps as ChevronUpIconProps,
};
