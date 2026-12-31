import { useState, type KeyboardEvent, type PointerEvent } from "react";
import type { ResourceSample as Sample } from "../../api";
import { INTERVAL_MS, RANGE_MS } from "./monitor";
import { formatPercent } from "./sample";

/** Readings further apart than this have a gap between them, as after the window was hidden. */
const GAP_MS = 4 * INTERVAL_MS;

const clock = (time: number) => new Date(time).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });

const lastOf = <T,>(list: T[]): T | undefined => list[list.length - 1];

/** Splits the samples where some are missing, so the line doesn't cross the gap. */
export function runs(samples: Sample[]): Sample[][] {
  const out: Sample[][] = [];
  for (const s of samples) {
    const last = lastOf(out);
    if (last && s.time - lastOf(last)!.time <= GAP_MS) last.push(s);
    else out.push([s]);
  }
  return out;
}

/**
 * A percentage over the last minutes, from 0 to 100. The pointer, or the arrow keys, pick a
 * reading, which is shown with its time and what `detail` says of it.
 */
export function UsageChart({ name, samples, value, detail }: { name: string; samples: Sample[]; value: (s: Sample) => number; detail?: (s: Sample) => string }) {
  // By its time, so it stays on the same reading while new ones move it to the left.
  const [picked, setPicked] = useState<number | null>(null);
  const last = lastOf(samples);
  const end = last?.time ?? 0;
  const x = (s: Sample) => 100 * (1 - (end - s.time) / RANGE_MS);
  const y = (s: Sample) => 100 - value(s);
  const shown = samples.find((s) => s.time === picked);

  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    const at = (100 * (e.clientX - box.left)) / box.width;
    let nearest = last;
    for (const s of samples) if (Math.abs(x(s) - at) < Math.abs(x(nearest!) - at)) nearest = s;
    setPicked(nearest?.time ?? null);
  };

  const onKeyDown = (e: KeyboardEvent) => {
    const step = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
    if (!step || !samples.length) return;
    e.preventDefault();
    const from = shown ? samples.indexOf(shown) : samples.length - 1;
    setPicked(samples[Math.min(Math.max(from + step, 0), samples.length - 1)].time);
  };

  return (
    <div>
      <div className="flex gap-2">
        <div
          role="group"
          aria-label={`${name} over the last 5 minutes${last ? `, now ${formatPercent(value(last))}` : ""}`}
          tabIndex={0}
          className="relative h-36 min-w-0 flex-1 outline-none focus-visible:ring-1 focus-visible:ring-accent"
          onPointerMove={onPointerMove}
          onPointerLeave={() => setPicked(null)}
          onKeyDown={onKeyDown}
          onBlur={() => setPicked(null)}
        >
          <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden className="absolute inset-0 size-full overflow-visible">
            {[0, 50, 100].map((v) => (
              <line key={v} x1={0} x2={100} y1={v} y2={v} className="stroke-line" strokeWidth={1} vectorEffect="non-scaling-stroke" />
            ))}
            {runs(samples).map((run) => {
              const line = run.map((s) => `${x(s)},${y(s)}`).join(" L");
              return (
                <g key={run[0].time}>
                  <path d={`M${x(run[0])},100 L${line} L${x(lastOf(run)!)},100 Z`} className="fill-status/10" />
                  <path
                    d={`M${line}`}
                    className="fill-none stroke-status"
                    strokeWidth={2}
                    strokeLinejoin="round"
                    strokeLinecap="round"
                    vectorEffect="non-scaling-stroke"
                  />
                </g>
              );
            })}
          </svg>
          {shown && <span className="pointer-events-none absolute inset-y-0 w-px bg-fg-muted" style={{ left: `${x(shown)}%` }} />}
          {(shown ?? last) && (
            <span
              className="pointer-events-none absolute size-2 -translate-1/2 rounded-full bg-status ring-2 ring-app"
              style={{ left: `${x((shown ?? last)!)}%`, top: `${y((shown ?? last)!)}%` }}
            />
          )}
          {shown && (
            <div
              role="status"
              className="pointer-events-none absolute top-1 z-10 rounded bg-panel-2 px-2 py-1 text-[12px] whitespace-nowrap shadow-lg ring-1 ring-line"
              style={x(shown) > 50 ? { right: `calc(${100 - x(shown)}% + 8px)` } : { left: `calc(${x(shown)}% + 8px)` }}
            >
              <div className="font-semibold text-fg">{formatPercent(value(shown))}</div>
              {detail && <div className="text-fg">{detail(shown)}</div>}
              <div className="text-fg-muted">{clock(shown.time)}</div>
            </div>
          )}
        </div>
        <div aria-hidden className="relative w-9 text-[11px] text-fg-muted tabular-nums">
          <span className="absolute top-0 -translate-y-1/2">100%</span>
          <span className="absolute top-1/2 -translate-y-1/2">50%</span>
          <span className="absolute top-full -translate-y-1/2">0%</span>
        </div>
      </div>
      <div aria-hidden className="mt-1.5 mr-11 flex justify-between text-[11px] text-fg-muted">
        <span>5 min ago</span>
        <span>Now</span>
      </div>
    </div>
  );
}
