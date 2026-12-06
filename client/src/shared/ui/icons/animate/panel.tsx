import { motion, type Variants } from 'motion/react';
import { createAnimatedIcon } from './create-animated-icon';

interface PanelGeometry {
  dividerX: number;
  travel: number;
  arrowPath: string;
  arrowDamping?: number;
}

export function createPanelIcon(name: string, { dividerX, travel, arrowPath, arrowDamping = 18 }: PanelGeometry) {
  const animations = {
    default: {
      rect: {},
      line: {
        initial: { x1: dividerX, y1: 3, x2: dividerX, y2: 21 },
        animate: {
          x1: dividerX + travel,
          y1: 3,
          x2: dividerX + travel,
          y2: 21,
          transition: { type: 'spring', damping: 18, stiffness: 200 },
        },
      },
      arrow: {
        initial: { x: 0 },
        animate: {
          x: travel,
          transition: { type: 'spring', damping: arrowDamping, stiffness: 200 },
        },
      },
    } satisfies Record<string, Variants>,
  } as const;

  const Icon = createAnimatedIcon(name, animations, (variants, playback) => (
    <>
      <motion.rect
        width={18}
        height={18}
        x={3}
        y={3}
        rx={2}
        ry={2}
        variants={variants.rect}
        {...playback}
      />
      <motion.line
        x1={dividerX}
        y1={3}
        x2={dividerX}
        y2={21}
        variants={variants.line}
        {...playback}
      />
      <motion.path
        d={arrowPath}
        variants={variants.arrow}
        {...playback}
      />
    </>
  ));
  return { Icon, animations };
}
