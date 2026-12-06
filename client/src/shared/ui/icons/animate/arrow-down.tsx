'use client';

import type { IconProps } from '@animate-ui/react/icons';
import { createArrowIcon } from './directional';

const { Icon: ArrowDown, animations } = createArrowIcon(
  'ArrowDown',
  'down',
  { normal: 'M12 5v14', pointing: 'M12 5v10' },
  { normal: 'm19 12-7 7-7-7', pointing: 'm19 8.5-7 7-7-7' },
);
type ArrowDownProps = IconProps<keyof typeof animations>;

export {
  animations,
  ArrowDown,
  ArrowDown as ArrowDownIcon,
  type ArrowDownProps,
  type ArrowDownProps as ArrowDownIconProps,
};
