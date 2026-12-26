// A menu's panel, contents and trigger share one clock. A reversal starts with the last drawn frame.

import type { PopLayout, PopRect } from './PopPlace';

export interface PopGlass extends PopRect {
  radius: number;
}

export interface PopRow {
  opacity: number;
  dy: number;
}

export interface PopFrame {
  progress: number;
  opacity: number;
  angle: number;
  rows: PopRow[];
}

const LAST_DELAY: number = 6;

export function popRowDelay(index: number): number {
  return Math.min(120, 30 + 16 * index);
}

export function popDuration(open: boolean, reduced: boolean): number {
  return reduced ? (open ? 150 : 120) : (open ? 340 : 240);
}

function unit(value: number): number { return Math.max(0, Math.min(value, 1)); }

function out(ms: number, duration: number): number {
  const remaining = 1 - unit(ms / duration);
  return 1 - remaining * remaining;
}

function mix(start: number, end: number, fraction: number): number {
  return start + (end - start) * fraction;
}

// Unit step response, critically damped on the way back.
function spring(ms: number, duration: number, open: boolean): number {
  if (ms >= duration) return 1;
  const t = 2 * Math.PI * ms / duration;
  if (!open) return 1 - Math.exp(-t) * (1 + t);
  const damping = 1 - 0.12;
  const frequency = Math.sqrt(1 - damping * damping);
  return 1 - Math.exp(-damping * t) * (Math.cos(frequency * t) + damping / frequency * Math.sin(frequency * t));
}

export function closedPop(): PopFrame {
  const rows: PopRow[] = [];
  for (let i = 0; i <= LAST_DELAY; i++) rows.push({ opacity: 0, dy: 8 });
  return { progress: 0, opacity: 0, angle: 0, rows };
}

export function popFrame(from: PopFrame, open: boolean, ms: number, reduced: boolean): PopFrame {
  const duration = popDuration(open, reduced);
  const target = open ? 1 : 0;
  const travel = reduced ? 1 : spring(ms, duration, open);
  const fade = reduced ? out(ms, duration) : open ? out(ms, 70) : out(ms - 130, 90);
  // All rows beyond the delay cap use the same sample, even in a long scrolling menu.
  const rows: PopRow[] = [];
  for (let i = 0; i <= LAST_DELAY; i++) {
    const old = from.rows[i];
    const amount = open ? out(ms - popRowDelay(i), 160) : out(ms, 80);
    rows.push({
      opacity: reduced ? 1 : mix(old.opacity, target, amount),
      dy: reduced ? 0 : open ? mix(old.dy, 0, amount) : old.dy,
    });
  }
  return {
    progress: reduced ? 1 : mix(from.progress, target, travel),
    opacity: mix(from.opacity, target, fade),
    angle: mix(from.angle, 45 * target, unit(travel)),
    rows,
  };
}

export function popRow(frame: PopFrame, index: number, count: number, up: boolean): PopRow {
  const near = Math.max(0, up ? count - index - 1 : index);
  const row = frame.rows[Math.min(LAST_DELAY, near)];
  return { opacity: row.opacity, dy: up ? row.dy : -row.dy };
}

export function popGlass(layout: PopLayout, frame: PopFrame): PopGlass {
  const a = layout.start;
  const b = layout.card;
  const p = frame.progress;
  return {
    x: mix(a.x, b.x, p), y: mix(a.y, b.y, p),
    width: mix(a.width, b.width, p), height: mix(a.height, b.height, p),
    radius: mix(Math.min(a.width, a.height) / 2, 22, p),
  };
}
