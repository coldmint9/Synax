'use client';

import { motion, type Variants } from 'motion/react';
import { createAnimatedIcon } from './create-animated-icon';

type Direction = 'up' | 'down' | 'left' | 'right';

const directions = {
  up: { axis: 'y', sign: -1 },
  down: { axis: 'y', sign: 1 },
  left: { axis: 'x', sign: -1 },
  right: { axis: 'x', sign: 1 },
} as const satisfies Record<Direction, { axis: 'x' | 'y'; sign: -1 | 1 }>;

function onAxis<Value>(axis: 'x' | 'y', value: Value) {
  return axis === 'x' ? { x: value } : { y: value };
}

type ArrowPath = { normal: string; pointing: string };

export function createArrowIcon(
  name: string,
  direction: Direction,
  shaft: ArrowPath,
  head: ArrowPath,
) {
  const { axis, sign } = directions[direction];
  const shift = `${sign * 25}%`;
  const glide = () => ({ ease: 'easeInOut' as const, duration: 0.3 });
  const loop = () => ({ ease: 'easeInOut' as const, duration: 0.6 });
  const point = ({ normal, pointing }: ArrowPath): Variants => ({
    initial: { d: normal, transition: glide() },
    animate: { d: pointing, transition: glide() },
  });
  const pointLoop = ({ normal, pointing }: ArrowPath): Variants => ({
    initial: { d: normal },
    animate: { d: [normal, pointing, normal], transition: loop() },
  });
  const animations = {
    default: {
      group: {
        initial: { ...onAxis(axis, 0), transition: glide() },
        animate: { ...onAxis(axis, shift), transition: glide() },
      },
      path1: {},
      path2: {},
    },
    'default-loop': {
      group: {
        initial: { ...onAxis(axis, 0) },
        animate: { ...onAxis(axis, [0, shift, 0]), transition: loop() },
      },
      path1: {},
      path2: {},
    },
    pointing: { group: {}, path1: point(shaft), path2: point(head) },
    'pointing-loop': { group: {}, path1: pointLoop(shaft), path2: pointLoop(head) },
    out: {
      group: {
        initial: { ...onAxis(axis, 0) },
        animate: {
          ...onAxis(axis, [0, `${sign * 150}%`, `${-sign * 150}%`, 0]),
          transition: {
            default: loop(),
            ...onAxis(axis, { ...loop(), times: [0, 0.5, 0.5, 1] }),
          },
        },
      },
      path1: {},
      path2: {},
    },
  } satisfies Record<string, Record<string, Variants>>;

  const Icon = createAnimatedIcon(name, animations, (variants, playback) => (
    <motion.g variants={variants.group} {...playback}>
      <motion.path d={shaft.normal} variants={variants.path1} {...playback} />
      <motion.path d={head.normal} variants={variants.path2} {...playback} />
    </motion.g>
  ));
  return { Icon, animations };
}

export function createChevronIcon(name: string, direction: Direction, path: string) {
  const { axis, sign } = directions[direction];
  const shift = sign * 4;
  const glide = () => ({ duration: 0.3, ease: 'easeInOut' as const });
  const animations = {
    default: {
      path: {
        initial: { ...onAxis(axis, 0), transition: glide() },
        animate: { ...onAxis(axis, shift), transition: glide() },
      },
    },
    'default-loop': {
      path: {
        initial: { ...onAxis(axis, 0) },
        animate: {
          ...onAxis(axis, [0, shift, 0]),
          transition: { duration: 0.6, ease: 'easeInOut' },
        },
      },
    },
  } satisfies Record<string, Record<string, Variants>>;

  const Icon = createAnimatedIcon(name, animations, (variants, playback) => (
    <motion.path d={path} variants={variants.path} {...playback} />
  ));
  return { Icon, animations };
}
