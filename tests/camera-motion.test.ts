import { test } from 'node:test';
import { equal, ok } from 'node:assert/strict';
import { CameraMotion, OverviewResolution } from '../src/web/camera-motion.js';

test('camera arrives at the same pose regardless of frame rate or idle time', () => {
  const motion = new CameraMotion();
  equal(motion.step(0, false), 1);
  for (const frames of [[210], [16, 34, 85, 110, 210]]) {
    const start = 500_000;
    motion.restart(start);
    let position = 0;
    for (const time of frames) position += (1 - position) * motion.step(start + time, false);
    ok(Math.abs(position - .875) < 1e-10);
    equal(motion.step(start + 420, false), 1);
    equal(motion.step(start + 421, false), 1);
  }
  motion.restart(600_000);
  equal(motion.step(601_000, false), 1);
});

test('reversing starts at the last drawn pose and reduced motion finishes immediately', () => {
  const motion = new CameraMotion();
  motion.restart(0);
  const position = motion.step(210, false);
  motion.restart(230);
  equal(motion.step(230, false), 0);
  equal(position * (1 - motion.step(440, false)), position / 8);
  equal(motion.step(450, true), 1);
  equal(motion.step(451, false), 1);
});

test('only slow turns in a wide overview temporarily lower the drawing resolution', () => {
  const resolution = new OverviewResolution();
  equal(resolution.ratio(10, false, 828), 1);
  equal(resolution.ratio(5000, true, 828), 1);
  equal(resolution.ratio(5016, true, 828), 1);
  equal(resolution.ratio(5200, true, 828), .625);
  equal(resolution.ratio(5216, true, 375), 1);
  equal(resolution.ratio(5232, false, 828), 1);
  equal(resolution.ratio(5800, true, 828), .625);
  equal(resolution.ratio(12000, true, 828), 1);
});
