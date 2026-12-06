'use client';

import type { IconProps } from '@animate-ui/react/icons';
import { createPanelIcon } from './panel';

const { Icon: PanelRightOpen, animations } = createPanelIcon('PanelRightOpen', {
  dividerX: 15, travel: -2, arrowPath: 'm10 15-3-3 3-3',
});
type PanelRightOpenProps = IconProps<keyof typeof animations>;

export {
  animations,
  PanelRightOpen,
  PanelRightOpen as PanelRightOpenIcon,
  type PanelRightOpenProps,
  type PanelRightOpenProps as PanelRightOpenIconProps,
};
