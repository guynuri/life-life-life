// Pure scheduler (SPEC 2.2 to 2.5). No DOM, no network. "Now" and work hours are inputs; times are epoch ms in device local time.
import { sortTasks, type Task } from "./tasks";

export interface WorkHours {
  startMin: number; // minutes after local midnight
  endMin: number;
  lunchStartMin: number; // [Decided] lunch is excluded from work time and is never Home
  lunchEndMin: number;
}
export interface Session {
  taskId: string;
  start: number;
  end: number;
}
export type Placement = Session;

export const DEFAULT_WORK_HOURS: WorkHours = { startMin: 9 * 60, endMin: 19 * 60, lunchStartMin: 12 * 60, lunchEndMin: 13 * 60 + 30 };
const RESERVE_MIN = 120; // [Assumed] last 2 hours of work time, never filled by Work day tasks
const SESSION_MIN = 60; // [Decided] default session length
const HORIZON_DAYS = 14; // [Assumed] window for tasks with no deadline (short fixed and Work day)
const STEP_MS = 15 * 60_000;
const MIN_REMAINDER_MIN = 15; // a big task missing less than this (a session shortened in Google) is left as it is // candidate starts and the work/home check use a 15-minute grid
const DAY_START_MIN = 9 * 60; // timed tasks (Big, Short fixed) stay between 9 AM and 10 PM local time
const DAY_END_MIN = 22 * 60;

export interface Interval {
  start: number;
  end: number;
}

// Places every task that has no sessions and is not held. Returns only new placements; a task with none is unplaced.
// A big task whose sessions add up to less than its duration (a session that did not happen was removed) gets the
// missing time placed again, on days it does not use yet, from now on.
// `external` is busy time from outside the app (Google Calendar events); none by default.
export function schedule(
  tasks: readonly Task[],
  sessions: readonly Session[],
  now: number,
  work: WorkHours,
  external: readonly Interval[] = [],
): Placement[] {
  const typeOf = new Map(tasks.map((task) => [task.id, task.type]));
  const busy: Interval[] = [...external];
  const dayUse = new Map<string, number>(); // Work day minutes already assigned, per local day
  for (const session of sessions) {
    if (typeOf.get(session.taskId) === "work_day") {
      const key = dayKey(session.start);
      dayUse.set(key, (dayUse.get(key) ?? 0) + (session.end - session.start) / 60_000);
    } else {
      busy.push({ start: session.start, end: session.end });
    }
  }

  const placements: Placement[] = [];
  for (const task of sortTasks(tasks)) {
    if (task.done || task.held) continue;
    const own = sessions.filter((session) => session.taskId === task.id);
    if (own.length > 0) {
      if (task.type !== "big") continue;
      const placed = placeRemainder(task, own, now, work, busy);
      if (placed) {
        placements.push(...placed);
        busy.push(...placed);
      }
      continue;
    }
    if (task.type === "work_day") {
      const placed = placeWorkDay(task, now, work, dayUse);
      if (placed) placements.push(...placed);
    } else {
      const placed = placeTimed(task, now, work, busy);
      if (placed) {
        placements.push(...placed);
        busy.push(...placed);
      }
    }
  }
  return placements;
}

// Big tasks: try the default session count first, then fewer, longer sessions until the task fits (SPEC 2.2).
// Short fixed tasks: one session, placed as early as possible in the window.
function placeTimed(task: Task, now: number, work: WorkHours, busy: readonly Interval[]): Placement[] | null {
  const deadline = task.deadline === null ? Infinity : Date.parse(task.deadline);
  const to =
    task.type === "big"
      ? Math.min(addDays(now, task.spreadDays ?? 0), deadline)
      : Math.min(deadline, addDays(now, HORIZON_DAYS));
  const spreadOffset = task.type === "big" ? 0.5 : 0; // big sessions aim at the middle of each slice of the window
  const maxSessions = task.type === "big" ? Math.ceil(task.durationMin / SESSION_MIN) : 1;
  // Sessions get their own days first. Sharing a day is allowed only when no placement exists otherwise (the deadline forces it).
  for (const distinctDays of [true, false]) {
    for (let count = maxSessions; count >= 1; count--) {
      const placed = tryPlace(task, count, Math.ceil(task.durationMin / count), now, to, spreadOffset, distinctDays, work, busy);
      if (placed) return placed;
    }
  }
  return null;
}

// The part of a big task that its sessions no longer cover, as sessions of about 60 minutes on days of their own, as early
// as fits: the deadline if set, else within a couple of days per missing session.
function placeRemainder(task: Task, own: readonly Session[], now: number, work: WorkHours, busy: readonly Interval[]): Placement[] | null {
  const missing = missingMinutes(task, own);
  if (missing === 0) return null;
  const maxSessions = Math.ceil(missing / SESSION_MIN);
  const to = remainderWindowEnd(task, own, now);
  const ownDays = new Set(own.map((s) => dayKey(s.start)));
  for (const distinctDays of [true, false]) {
    for (let count = maxSessions; count >= 1; count--) {
      const placed = tryPlace(task, count, Math.ceil(missing / count), now, to, 0, distinctDays, work, busy, distinctDays ? ownDays : new Set());
      if (placed) return placed;
    }
  }
  return null;
}

// Minutes of a big task that its sessions no longer cover, or 0 when nothing worth placing is missing.
export function missingMinutes(task: Pick<Task, "type" | "durationMin">, own: readonly Pick<Session, "start" | "end">[]): number {
  if (task.type !== "big") return 0;
  const missing = task.durationMin - own.reduce((sum, s) => sum + (s.end - s.start) / 60_000, 0);
  return missing >= MIN_REMAINDER_MIN ? missing : 0;
}

// Where the missing time of a big task may land: its deadline, else a couple of days per missing hour. `now` when nothing
// is missing. Placement reads busy time up to here (calendarSync.ts).
export function remainderWindowEnd(task: Pick<Task, "type" | "durationMin" | "deadline">, own: readonly Session[], now: number): number {
  const missing = missingMinutes(task, own);
  if (missing === 0) return now;
  return task.deadline === null ? addDays(now, Math.ceil(missing / SESSION_MIN) + 1) : Date.parse(task.deadline);
}

function tryPlace(
  task: Task,
  count: number,
  lengthMin: number,
  from: number,
  to: number,
  offset: number,
  distinctDays: boolean,
  work: WorkHours,
  busy: readonly Interval[],
  takenDays: ReadonlySet<string> = new Set(),
): Placement[] | null {
  const length = lengthMin * 60_000;
  const local: Interval[] = [...busy];
  const usedDays = new Set<string>(takenDays);
  const placed: Placement[] = [];
  for (let i = 0; i < count; i++) {
    const target = from + ((i + offset) * (to - from)) / count;
    const start = nearestSlot(task, target, from, to, length, distinctDays ? usedDays : null, work, local);
    if (start === null) return null;
    const session = { taskId: task.id, start, end: start + length };
    placed.push(session);
    local.push(session);
    usedDays.add(dayKey(start));
  }
  return placed;
}

// The free start (on the grid, inside one day and the 9 AM to 10 PM window, on a day not yet used when `usedDays` is set)
// closest to the target.
function nearestSlot(
  task: Task,
  target: number,
  from: number,
  to: number,
  length: number,
  usedDays: Set<string> | null,
  work: WorkHours,
  busy: readonly Interval[],
): number | null {
  let best: number | null = null;
  for (let start = Math.ceil(from / STEP_MS) * STEP_MS; start + length <= to; start += STEP_MS) {
    const key = dayKey(start);
    if (usedDays?.has(key) || dayKey(start + length - 1) !== key) continue;
    if (!inDayWindow(start, start + length)) continue;
    if (!fitsPlace(task.conditionPlace, start, start + length, work)) continue;
    if (busy.some((b) => start < b.end && b.start < start + length)) continue;
    if (best === null || Math.abs(start - target) < Math.abs(best - target)) best = start;
  }
  return best;
}

// Work day tasks have no time slot: they take the earliest work day whose non-reserve time has room (SPEC 2.4).
function placeWorkDay(task: Task, now: number, work: WorkHours, dayUse: Map<string, number>): Placement[] | null {
  const deadline = task.deadline === null ? Infinity : Date.parse(task.deadline);
  const horizonEnd = Math.min(deadline, addDays(now, HORIZON_DAYS));
  const capacity = workDayCapacity(work);
  const today = new Date(now);
  for (let i = 0; ; i++) {
    const day = new Date(today.getFullYear(), today.getMonth(), today.getDate() + i);
    if (at(day, work.endMin - RESERVE_MIN) > horizonEnd) return null;
    const start = at(day, work.startMin);
    // Work days are Sunday to Thursday. Today still counts while its work time before the reserve is not over, so a
    // task rolled over from an earlier day lands on today when the app is opened during the work day.
    if (day.getDay() > 4 || at(day, work.endMin - RESERVE_MIN) <= now) continue;
    const key = dayKey(start);
    const used = dayUse.get(key) ?? 0;
    if (used + task.durationMin > capacity) continue;
    dayUse.set(key, used + task.durationMin);
    return [{ taskId: task.id, start, end: start + task.durationMin * 60_000 }];
  }
}

// Where a session counts as being: its Place condition if set, Work for Work day tasks, and for Place = Any,
// Work when it starts in work time, else Home. Used to color calendar events and to group the daily summary.
export function sessionPlace(task: Pick<Task, "type" | "conditionPlace">, start: number, work: WorkHours): "work" | "home" {
  if (task.type === "work_day" || task.conditionPlace === "work") return "work";
  if (task.conditionPlace === "home") return "home";
  return isWorkTime(start, work) ? "work" : "home";
}

// Minutes of work time a Work day task may fill on one day: work hours minus lunch minus the reserve.
function workDayCapacity(work: WorkHours): number {
  let minutes = 0;
  for (let m = work.startMin; m < work.endMin - RESERVE_MIN; m++) {
    if (m < work.lunchStartMin || m >= work.lunchEndMin) minutes++;
  }
  return minutes;
}

// The whole interval lies between DAY_START_MIN and DAY_END_MIN on its (single) local day.
function inDayWindow(start: number, end: number): boolean {
  const date = new Date(start);
  const from = date.getHours() * 60 + date.getMinutes();
  return from >= DAY_START_MIN && from + (end - start) / 60_000 <= DAY_END_MIN;
}

// Every 15-minute grid cell in [start, end) must be work time (place Work), or none may be inside work hours (place Home).
function fitsPlace(place: Task["conditionPlace"], start: number, end: number, work: WorkHours): boolean {
  if (place === "any") return true;
  for (let cell = Math.floor(start / STEP_MS) * STEP_MS; cell < end; cell += STEP_MS) {
    const ok = place === "work" ? isWorkTime(cell, work) : !inWorkHours(cell, work) && !inLunch(cell, work);
    if (!ok) return false;
  }
  return true;
}

// Work time: work hours, outside lunch. Lunch is neither work nor home (SPEC 2.4).
function isWorkTime(time: number, work: WorkHours): boolean {
  return inWorkHours(time, work) && !inLunch(time, work);
}

function inLunch(time: number, work: WorkHours): boolean {
  const minute = minuteOfDay(time);
  return minute >= work.lunchStartMin && minute < work.lunchEndMin;
}

// Inside the work span on a work day, lunch included. Home tasks must stay outside this span.
function inWorkHours(time: number, work: WorkHours): boolean {
  const minute = minuteOfDay(time);
  return new Date(time).getDay() <= 4 && minute >= work.startMin && minute < work.endMin;
}

function minuteOfDay(time: number): number {
  const date = new Date(time);
  return date.getHours() * 60 + date.getMinutes();
}

// Local calendar day key; sessions on the same key share a day.
function dayKey(time: number): string {
  const date = new Date(time);
  return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
}

// Same wall-clock time, n local days later (keeps working across daylight-saving changes).
function addDays(time: number, days: number): number {
  const date = new Date(time);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days, date.getHours(), date.getMinutes(), date.getSeconds(), date.getMilliseconds()).getTime();
}

// Local time at minute `min` of the given calendar day.
function at(day: Date, min: number): number {
  return new Date(day.getFullYear(), day.getMonth(), day.getDate(), 0, min).getTime();
}
