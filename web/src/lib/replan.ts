// Pure re-planning rules (SPEC 2.3). No DOM, no network. Decides which placed tasks lose their placement and are placed again.
// Runs on every placement run (opening Tasks, Refresh), before new placements are made.
import type { Task } from "./tasks";

export interface ReplanSession {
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
}

// Rollover: a Short fixed or Work day task whose sessions all ended before today, and is not done, moves forward.
// Big tasks keep their sessions: a past session of a big task may have been done, and the app cannot tell.
// Conflict: a Big or Short fixed task with an upcoming session that overlaps busy time from outside the app
// (`external` must not include the app's own session events). A big task is placed again only while none of its
// sessions has started, so work already done is not counted twice.
export function replan(tasks: readonly Task[], sessions: readonly ReplanSession[], external: readonly ReplanSpan[], now: number): Replan {
  const today = startOfDay(now);
  const byTask = new Map<string, ReplanSession[]>();
  for (const session of sessions) byTask.set(session.taskId, [...(byTask.get(session.taskId) ?? []), session]);

  const rollover: string[] = [];
  const conflict: string[] = [];
  for (const task of tasks) {
    const own = byTask.get(task.id);
    if (task.done || task.held || !own || own.length === 0) continue;
    if (task.type !== "big" && own.every((s) => s.end <= today)) {
      rollover.push(task.id);
      continue;
    }
    if (task.type === "work_day") continue; // no time slot, so nothing to clash with
    if (task.type === "big" && own.some((s) => s.start <= now)) continue;
    const clashes = own.some((s) => s.start > now && external.some((b) => s.start < b.end && b.start < s.end));
    if (clashes) conflict.push(task.id);
  }
  return { rollover, conflict };
}

function startOfDay(time: number): number {
  const date = new Date(time);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}
