// Pure re-planning rules (SPEC 2.3). No DOM, no network. Decides which placed tasks lose their placement and are placed again.
// Runs on every placement run (opening Tasks, Refresh), before new placements are made.
import type { Task } from "./tasks";

export interface ReplanSession {
  id: string;
  taskId: string;
  start: number;
  end: number;
}

export interface ReplanSpan {
  start: number;
  end: number;
}

export interface Replan {
  rollover: string[]; // not done by the end of its day: moves to the next possible day
  conflict: string[]; // an upcoming session now overlaps another event: placed again
  dropSessions: string[]; // big tasks: only the clashing sessions go; the scheduler places the missing time again
}

// Rollover: a Short fixed or Work day task whose sessions all ended before today, and is not done, moves forward.
// Big tasks keep their past sessions: they count as done unless marked "Didn't happen" on the Tasks screen, which removes
// the session so the scheduler places the missing time again.
// Conflict: an upcoming session that overlaps busy time from outside the app, or a session I placed myself (`external`
// must not include the app's other session events). A Short fixed task is placed again whole. For a big task only the clashing sessions are dropped,
// so its other sessions, done or still ahead, stay where they are.
// `pinned` holds the sessions I placed myself; they are never moved for a clash.
export function replan(
  tasks: readonly Task[],
  sessions: readonly ReplanSession[],
  external: readonly ReplanSpan[],
  now: number,
  pinned: ReadonlySet<string> = new Set(),
): Replan {
  const today = startOfDay(now);
  const byTask = new Map<string, ReplanSession[]>();
  for (const session of sessions) byTask.set(session.taskId, [...(byTask.get(session.taskId) ?? []), session]);

  const rollover: string[] = [];
  const conflict: string[] = [];
  const dropSessions: string[] = [];
  for (const task of tasks) {
    const own = byTask.get(task.id);
    if (task.done || task.held || !own || own.length === 0) continue;
    if (task.type !== "big" && own.every((s) => s.end <= today)) {
      rollover.push(task.id);
      continue;
    }
    if (task.type === "work_day") continue; // no time slot, so nothing to clash with
    const clashing = own.filter((s) => s.start > now && !pinned.has(s.id) && external.some((b) => s.start < b.end && b.start < s.end));
    if (clashing.length === 0) continue;
    if (task.type === "big") dropSessions.push(...clashing.map((s) => s.id));
    else conflict.push(task.id);
  }
  return { rollover, conflict, dropSessions };
}

function startOfDay(time: number): number {
  const date = new Date(time);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}
