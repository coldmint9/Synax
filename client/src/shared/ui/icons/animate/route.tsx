'use client';

import { motion, type Variants } from 'motion/react';
import type { IconProps } from '@animate-ui/react/icons';
import { createAnimatedIcon } from './create-animated-icon';

type RouteProps = IconProps<keyof typeof animations>;

const animations = {
  default: {
    circle1: {},
    circle2: {},
    path: {
      initial: {
        opacity: 1,
        pathLength: 1,
      },
      animate: {
        opacity: [0, 1],
        pathLength: [0.05, 1],
        transition: {
          duration: 0.8,
          ease: 'easeInOut',
          opacity: {
            duration: 0.01,
          },
        },
      },
    },
  } satisfies Record<string, Variants>,
  'default-loop': {
    circle1: {},
    circle2: {},
    path: {
      initial: {
        opacity: 1,
        pathLength: 1,
      },
      animate: {
        opacity: [1, 0, 1],
        pathLength: [1, 0.05, 1],
        transition: {
          duration: 1.6,
          ease: 'easeInOut',
          opacity: {
            duration: 0.01,
          },
        },
      },
    },
  } satisfies Record<string, Variants>,
} as const;

const Route = createAnimatedIcon('Route', animations, (variants, playback) => (
  <>
    <motion.circle
      cx="6"
      cy="19"
      r="3"
      variants={variants.circle1}
      {...playback}
    />
    <motion.path
      d="M9 19h8.5a3.5 3.5 0 0 0 0-7h-11a3.5 3.5 0 0 1 0-7H15"
      variants={variants.path}
      {...playback}
    />
    <motion.circle
      cx="18"
      cy="5"
      r="3"
      variants={variants.circle2}
      {...playback}
    />
  </>
));

export {
  animations,
  Route,
  Route as RouteIcon,
  type RouteProps,
  type RouteProps as RouteIconProps,
};
