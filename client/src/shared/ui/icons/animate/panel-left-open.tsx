'use client';

import type { IconProps } from '@animate-ui/react/icons';
import { createPanelIcon } from './panel';

const { Icon: PanelLeftOpen, animations } = createPanelIcon('PanelLeftOpen', {
  dividerX: 9, travel: 2, arrowPath: 'm14 9 3 3-3 3',
});
type PanelLeftOpenProps = IconProps<keyof typeof animations>;

export {
  animations,
  PanelLeftOpen,
  PanelLeftOpen as PanelLeftOpenIcon,
  type PanelLeftOpenProps,
  type PanelLeftOpenProps as PanelLeftOpenIconProps,
};
