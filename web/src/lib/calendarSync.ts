// Ties Google Calendar to the stored tasks and sessions (SPEC 1, 2.5). Google is called first where an event changes,
// so a failed Google call leaves the stored state as it was.
import { allDayEventBody, busyHorizon, busySpans, decideSync, eventBody, isSessionEvent, pinnedSessionIds, pinnedTags, rfc3339, type GoogleEvent } from "./calendarEvents";
import { createEvent, deleteEvent, getEvent, listAllEvents, patchEvent } from "./calendar";
import { deleteSession, deleteSessionsOf, deleteTask, getWorkHours, holdTask, insertSessions, listSessions, listTasks, moveSession, setDone, setUnplaced, type NewSession, type StoredSession } from "./tasksData";
import { missingMinutes, remainderWindowEnd, schedule, sessionPlace, type Placement, type WorkHours } from "./scheduler";
import { replan } from "./replan";
import { newlyUnplacedTitles, placementReminder } from "./reminders";
import { insertReminder } from "./remindersData";
import type { Task } from "./tasks";

// Session events always live on the primary calendar (SPEC 1).
const PRIMARY = "primary";


// Moved events move their session; deleted events unschedule their task (SPEC 1). Runs before placement.
export async function syncCalendar(token: string | null): Promise<void> {
  const deletedTasks = new Set<string>();
  for (const session of await listSessions()) {
    if (session.calendarEventId === null) continue;
    const decision = decideSync(session, await getEvent(token, PRIMARY, session.calendarEventId));
    if (decision.kind === "move") {
      // I moved it in Google: tag the event so the clash check leaves it there, then store the new time.
      await patchEvent(token, PRIMARY, session.calendarEventId, pinnedTags(session));
      await moveSession(session.id, decision.start, decision.end);
    }
    if (decision.kind === "deleted") deletedTasks.add(session.taskId);
  }
  for (const taskId of deletedTasks) await unscheduleTask(token, taskId);
}

// Places unplaced, unheld tasks, creating one event per session. All-or-nothing for the run: if Google or the
// database fails, the events created in this run are removed again and the error is thrown.
// Before placing, tasks left undone on an earlier day roll over, and upcoming sessions that now clash with another
// event are placed again (replan.ts). Both show up in the run's placement message, so nothing moves silently.
export async function placeTasks(token: string | null, now: number): Promise<Placement[]> {
  await syncCalendar(token);
  const [tasks, work] = await Promise.all([listTasks(), getWorkHours()]);
  let sessions = await listSessions();

  // Busy time must cover every upcoming session (for the clash check) and every window where a task could land.
  const lastSessionEnd = sessions.reduce((end, s) => Math.max(end, s.end), now);
  let horizon = Math.max(lastSessionEnd, placementHorizon(tasks, sessions, now));
  let events = await readEvents(token, now, horizon);

  // A session I placed myself on top of another task's session wins over it, so pinned timed sessions count as busy
  // in the clash check too. Work day sessions have no real time slot and are left out.
  const pinned = pinnedSessionIds(events);
  const workDayIds = new Set(tasks.filter((t) => t.type === "work_day").map((t) => t.id));
  const pinnedBusy = sessions.filter((s) => pinned.has(s.id) && !workDayIds.has(s.taskId)).map((s) => ({ start: s.start, end: s.end }));
  const { rollover, conflict, dropSessions } = replan(tasks, sessions, [...othersBusy(events), ...pinnedBusy], now, pinned);
  const moving = [...rollover, ...conflict];
  if (moving.length > 0 || dropSessions.length > 0) {
    for (const taskId of moving) await replacePlacement(token, taskId);
    for (const id of dropSessions) {
      const session = sessions.find((s) => s.id === id);
      if (session) await dropSession(token, session);
    }
    sessions = await listSessions();
    const wider = placementHorizon(tasks, sessions, now);
    if (wider > horizon) {
      horizon = wider;
      events = await readEvents(token, now, horizon);
    }
  }

  // The app's own session events are left out: the stored sessions already block their time.
  const placed = schedule(tasks, sessions, now, work, othersBusy(events));
  const rows = placed.length > 0 ? await insertPlacements(token, tasks, placed, work) : [];
  await announceUnplaced(tasks, sessions, rows, now);
  return rows;
}

function unplacedTasks(tasks: Task[], sessions: StoredSession[]): Task[] {
  return tasks.filter((t) => !t.held && !t.done && !sessions.some((s) => s.taskId === t.id));
}

// The end of busy time a run needs: every window where an unplaced task, or a big task's missing time, can land.
function placementHorizon(tasks: Task[], sessions: StoredSession[], now: number): number {
  const missing = tasks
    .filter((t) => !t.held && !t.done)
    .map((t) => remainderWindowEnd(t, sessions.filter((s) => s.taskId === t.id), now));
  return Math.max(busyHorizon(unplacedTasks(tasks, sessions), now), ...missing);
}

// Every calendar is read, so a fixed event on any category blocks placement (design, call 5).
async function readEvents(token: string | null, from: number, to: number): Promise<GoogleEvent[]> {
  return (await listAllEvents(token, from, to)).map((item) => item.event);
}

function othersBusy(events: GoogleEvent[]) {
  return busySpans(events.filter((event) => !isSessionEvent(event)));
}

async function insertPlacements(token: string | null, tasks: Task[], placed: Placement[], work: WorkHours): Promise<NewSession[]> {
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const created: string[] = [];
  const rows: NewSession[] = [];
  try {
    for (const p of placed) {
      const task = byId.get(p.taskId);
      if (!task) continue;
      const id = crypto.randomUUID();
      // Work day tasks get an all-day event on their day; the others a timed event colored work or home.
      const body =
        task.type === "work_day"
          ? allDayEventBody(task, { id, start: p.start })
          : eventBody(task, { id, start: p.start, end: p.end }, sessionPlace(task, p.start, work));
      const calendarEventId = await createEvent(token, PRIMARY, body);
      created.push(calendarEventId);
      rows.push({ id, taskId: p.taskId, start: p.start, end: p.end, calendarEventId });
    }
    await insertSessions(rows);
  } catch (error) {
    await Promise.all(created.map((eventId) => deleteEvent(token, PRIMARY, eventId).catch(() => undefined)));
    throw error;
  }
  return rows;
}

// SPEC 5: one batched placement message per run. A task is announced as unplaced only when it becomes unplaced
// in this run and has a deadline it cannot meet. The unplaced flag is saved after the message is queued, so a failed run is retried.
async function announceUnplaced(tasks: Task[], sessions: StoredSession[], placedRows: NewSession[], now: number): Promise<void> {
  const placedIds = new Set([...sessions.map((s) => s.taskId), ...placedRows.map((r) => r.taskId)]);
  // A big task whose missing time (a session that did not happen, or clashed) could not be placed again counts too.
  const all = [...sessions, ...placedRows];
  const short = (t: Task) => missingMinutes(t, all.filter((s) => s.taskId === t.id)) > 0;
  const unplaced = tasks.filter((t) => !t.done && !t.held && (!placedIds.has(t.id) || short(t)));
  const newly = newlyUnplacedTitles(unplaced.map((t) => ({ title: t.title, deadline: t.deadline, wasUnplaced: t.unplaced })));
  const titles = new Map(tasks.map((t) => [t.id, t.title]));
  const reminder = placementReminder(
    placedRows.map((r) => ({ taskTitle: titles.get(r.taskId) ?? "task", start: r.start })),
    newly,
    now,
    Intl.DateTimeFormat().resolvedOptions().timeZone,
    crypto.randomUUID(),
  );
  if (reminder) await insertReminder(reminder);

  const unplacedIds = new Set(unplaced.map((t) => t.id));
  const changed = tasks.filter((t) => t.unplaced !== unplacedIds.has(t.id));
  await setUnplaced(changed.filter((t) => !t.unplaced).map((t) => t.id), true);
  await setUnplaced(changed.filter((t) => t.unplaced).map((t) => t.id), false);
}

// Removes the task's events from Google, then holds the task (SPEC 2.5). Used by Unschedule and by sync.
export async function unscheduleTask(token: string | null, taskId: string): Promise<void> {
  await removeEvents(token, taskId);
  await holdTask(taskId);
}

// Removes the task's events from Google, then deletes its sessions so placement runs again (SPEC 2.5, edits).
export async function replacePlacement(token: string | null, taskId: string): Promise<void> {
  await removeEvents(token, taskId);
  await deleteSessionsOf(taskId);
}

// Removes the task's events from Google, then deletes the task and its sessions (SPEC 2.5).
export async function deleteTaskWithEvents(token: string | null, taskId: string): Promise<void> {
  await removeEvents(token, taskId);
  await deleteTask(taskId);
}

// Removes the task's events and sessions, then marks it done. It is not placed again unless reopened.
export async function completeTask(token: string | null, taskId: string): Promise<void> {
  await removeEvents(token, taskId);
  await deleteSessionsOf(taskId);
  await setDone(taskId, true);
}

// Removes one session and its event (a big-task session that did not happen, or now clashes). The task stays placed; the
// next placement run places the missing time again (scheduler.ts).
// The stored session goes first: a session whose event is gone would make the next sync unschedule the whole task.
// If the event cannot be deleted, the session is put back and the error is thrown, so nothing is left half done.
export async function dropSession(token: string | null, session: StoredSession): Promise<void> {
  await deleteSession(session.id);
  if (session.calendarEventId === null) return;
  try {
    await deleteEvent(token, PRIMARY, session.calendarEventId);
  } catch (error) {
    await insertSessions([session]).catch(() => undefined);
    throw error;
  }
}

// Updates the event's time first, then the stored session.
// A session I move is pinned: the clash check leaves it where I put it.
export async function moveSessionWithEvent(token: string | null, session: StoredSession, start: number, end: number): Promise<void> {
  if (session.calendarEventId !== null) {
    await patchEvent(token, PRIMARY, session.calendarEventId, {
      start: { dateTime: rfc3339(start) },
      end: { dateTime: rfc3339(end) },
      ...pinnedTags(session),
    });
  }
  await moveSession(session.id, start, end);
}

async function removeEvents(token: string | null, taskId: string): Promise<void> {
  for (const session of await listSessions()) {
    if (session.taskId === taskId && session.calendarEventId !== null) await deleteEvent(token, PRIMARY, session.calendarEventId);
  }
}
