# life-life-life: product spec

Personal iPhone PWA (single user) for the things I forget. This spec says what the app should do. The code is being rewritten from this spec. Setup, stack, and status are in the project's setup notes.

## How to read this spec

Every behavior is tagged with where it came from:

- **[Decided]**: I confirmed it, in the original spec or in questions in other branches.
- **[Assumed]**: someone (an agent or the spec writer) chose it. Build it this way unless I say otherwise.

Where this spec differs from the original spec, the change is listed under "Changes from the original spec" at the end.

## Principles

- Scheduling is automatic, but nothing happens silently. Every placement is announced, and I can move or undo it. [Decided]
- Edits I make in Google Calendar win over the app for times. The app only changes events it created itself. [Decided]
- A failed save or a failed read is shown to me. It is never swallowed, and the screen shows what is actually stored, not what I tried to save. [Assumed]
- All times are the device's local time. Sessions keep their wall-clock time across daylight-saving changes. [Decided]

## Pages

- [Decided] The app is one page with tabs: Today, Events, Tasks, People, Mood. Events holds fixed-time events (add, edit, delete); Today only lists today's. Each tab has its own URL: #/today, #/events, #/tasks, #/people, #/mood. Opening a tab adds a history entry, so back, forward, and reload keep the open tab. An empty or unknown hash opens Today. Sign-in and sign-out stay at the top of the page.
- [Decided] Text I type and the titles shown follow the language: Hebrew reads right to left, English left to right, decided by the text itself.
- [Decided] The top bar has a Refresh button on every page. It re-reads Google, runs placement, and then reloads the stored data on every page.

## 1. Google Calendar

- Read events from every calendar I can write to. Task sessions are created on my primary calendar. A refresh re-reads Google, so edits I make there appear in the app. [Decided]
- Read busy times from every calendar I can write to, to find open slots for the scheduler. [Decided]
- I can add, edit, and delete fixed-time events from the app: title, start, duration (entered as hours and minutes, e.g. 2 h 45 min), and category. A category is one of my Google calendars. The event gets that calendar's default reminders. Fixed events show on Today and block time for placed tasks. Google Calendar stays the only place they are stored. [Decided]
- Create calendar events for scheduled tasks. Each app-created event links back to its task. [Decided]
  - One event per session, titled with the task's title. [Assumed]
  - Events are colored by place: one color for work, another for home. A Place = Any session takes the color of where it lands. [Decided]
- Sync on each refresh: [Decided]
  - If an app-created event was moved, the task's scheduled time moves to match. The move is accepted even if the new time breaks the task's Condition (for example, a Work task moved to 21:00). [Decided]
  - If an app-created event was deleted, the task becomes unscheduled.
  - Other edits to events are ignored.
- After I delete an app-created event, its task stays unscheduled and is held out of automatic placement until I reschedule it. [Decided]
- Unscheduling or deleting a task updates Google Calendar: its calendar events are removed. [Decided]
- Editing the duration or deadline of a placed task removes its calendar events first, then the sessions, and placement runs again. [Decided]
- Busy times are read for the whole window in which each unplaced task can be placed, not a fixed span. [Decided]
- Work day tasks get a free (not busy) all-day event on their assigned day, so they show on the calendar. [Decided, changed from "no calendar events"]
- With no Google access, no placement runs, including for Work day tasks. [Decided]
- Sign-in requests calendar access. [Decided]
- The Google OAuth app is published (out of "Testing"), so access does not lapse after 7 days. [Decided]
- If Google access can no longer be refreshed, the app shows a "Reconnect Google" prompt. It does not fail silently. [Decided]

## 2. Tasks and scheduling

### 2.1 Task fields

- **Title**, required. [Assumed]
- **Type**, required. Three types: [Decided] (the field was called "Kind"; renamed to "Type")
  - *Big*: a task that takes several sessions, spread over time. [Decided]
  - *Work day*: a task done on a work day (Sunday to Thursday). It has no time slot; see 2.4. Its Condition is always Place = Work. [Decided]
  - *Short fixed item*: a short task of a fixed length, like shopping. [Decided]
- **Duration**, required. Entered as hours and minutes (e.g. 2 h 45 min), either may be blank; stored as total minutes. For a big task, this is the total time across all its sessions. [Assumed]
- **Topic**, optional free text. Blank means no topic. Shown on the task. [Decided]
- **Deadline**, optional. The latest time the task may be done. [Assumed]
- **Spread over (days)**, required for a big task. [Decided] Not used for other types. [Assumed]
- **Condition**, optional. A condition limits where a task can go. The only condition for now is **Place**: Any (default), Work, or Home. [Decided]

### 2.2 Big tasks: sessions and the spread window

- [Decided] The spread window runs from now until the earlier of the deadline and now plus "Spread over (days)". A deadline earlier than the spread window wins.
- [Assumed] The sessions are spaced evenly across the spread window.
- [Decided] Sessions are 60 minutes by default. If the task does not fit that way, each session is made longer, on average, so the task fits. There is no maximum session length. [Decided]
- [Assumed] No two sessions of the same big task fall on the same day.
- [Assumed] If the task still cannot fit, none of its sessions are placed, and the task shows as unplaced.
- [Assumed] If the spread window has fewer days than sessions, the sessions are made longer so that the task fits in the days available.

### 2.3 Order and when placement runs

- Tasks are placed earliest deadline first. Tasks with no deadline are placed after those with one. [Assumed]
- Placement runs on every refresh and after any task change, for tasks that are not placed and are not held out (see 2.5). [Decided]
- Before placing, each run re-plans: [Decided]
  - A Short fixed or Work day task not done by the end of its day moves to the next possible day: a Work day task to the next work day (Thursday to Sunday), any other task to the next free slot. [Decided] Big tasks keep their past sessions: each counts as done unless I mark it "Didn't happen" (2.5). [Decided]
  - A task whose upcoming session now overlaps another calendar event is placed again. [Decided] For a big task only the clashing session is removed, and its time is placed again like a missed session. [Assumed] A session I placed myself (moved in Google or with Move) is never moved for a clash. [Decided, from "edits I make in Google Calendar win"] A big task whose missing time cannot fit by its deadline is announced and marked "Part unplaced". [Assumed]
  - Moves are announced with the run's placement message. [Assumed]

### 2.4 Work and home

- Work hours: Sunday to Thursday, 09:00 to 19:00 local time. [Decided]
- Work hours are editable. [Decided] Where I edit them is [Assumed]: in the app's settings.
- Lunch, 12:00 to 13:30, is not available work time. It is excluded from the work hours used for scheduling. [Decided]
- Friday and Saturday are days off. [Decided]
- Any time outside work hours counts as home. [Decided]
- Lunch is not home. A Home task never lands in work hours, lunch included, so its placement is outside the work span (9:00 to 19:00, Sunday to Thursday). [Decided, changed from "lunch counts as home"]
- **Work day** tasks have no time slot, so the lunch window does not apply to them. The scheduler assigns each one to a work day, and their durations add up within that day, so a day can hold several tasks and still have time left. [Decided]
  - Each work day keeps about 2 hours of work time open as a hard reserve (assumed to be the last 2 hours before 19:00). Work day tasks never fill it. [Decided, reserve window Assumed]
  - A Work day task can be assigned to today while today's work time (before the reserve) is not over. [Assumed]
  - If a Work day task does not fit on its assigned day, it moves to another day in its window, before its deadline if one is set. [Decided]
  - If it still cannot fit by its deadline, it is unplaced and I am notified (section 5). [Decided]
- The **Place** condition limits where a task goes. [Assumed]
  - Work: every minute of the placement falls in work hours.
  - Home: every minute falls outside work hours, lunch included.
  - Any: no limit.
  - When a place is set, a placement never straddles the boundary.
- A session with Place = Any may cross the work/home boundary. It is shown as one session, not split. [Assumed]

### 2.5 Announcements, changes, and holds

- [Decided] Every new placement is announced to me. Delivery is covered by the reminders feature, section 5.
- [Decided] I can move or undo any placement.
- [Decided] Undo returns the task to unscheduled. The task is then held out of automatic placement until I reschedule it. The same hold applies after I delete its calendar event (section 1).
- [Decided] I move a session by tapping it and choosing a new time. Undo unschedules it. A "Schedule" action on the task releases the hold.
- [Decided] Editing the duration or deadline of a placed task replaces its placement: its sessions are removed and the task is placed again in the next placement run.
- [Decided] Work day sessions cannot be moved to another day in the UI, for now.
- [Decided] A past session of a big task shows as happened. I can mark it "Didn't happen": the session and its calendar event are removed, and the missing time is placed again from now on, on a day the task does not use yet, before the deadline if one is set (else within a couple of days per missing hour). [Decided, placement Assumed] Less than 15 missing minutes (an event shortened in Google) is left as it is. [Assumed]
- [Decided] Each task has an "Unschedule" button and a "Delete task" button. Both update Google Calendar accordingly.

### 2.6 Unplaced and unscheduled tasks

- [Assumed] A task that cannot be placed is unplaced. It stays on the Tasks screen, marked as unplaced.
- [Assumed] A task I unscheduled (by undo or by deleting its event) is unscheduled, not unplaced. It stays on the Tasks screen, marked as unscheduled, until I reschedule it.

### 2.7 Tasks screen

- Lists all tasks, earliest deadline first, then tasks with no deadline. [Assumed]
- Each row shows title, topic (if any), type, spread (for big tasks), deadline (if any), and status: placed, unplaced, or unscheduled (held). [Assumed]
- I can add and delete tasks. [Assumed]
- Deleting asks for confirmation. [Assumed]
- Topics are a label only. Grouping tasks under topics is not built. [Decided]
- Editing a task after creation: title, duration, and deadline. [Decided]
- Type and spread days are set at creation and cannot be changed afterward. [Decided]

## 3. People and reach-outs

### 3.1 Person fields

- **Name**, required. [Assumed]
- **Tier**, 1 to 3, required. New people default to tier 2. [Assumed]
- **Interval override** in days, optional. Must be a whole number, 1 or more. [Assumed] A blank field means use the tier default.
- **Last contacted**, optional. [Assumed]

### 3.2 Due rule

- Tier default intervals: tier 1 every 7 days, tier 2 every 14 days, tier 3 every 30 days. [Decided]
- A person's override, when set, wins over the tier default. [Decided]
- A person who has never been contacted counts from the day they were added. They become due one interval after I add them. [Decided]
- A person is due when the time since their last contact (or since they were added) reaches their interval. [Assumed]
- A person who becomes due triggers a reminder to contact them (section 5).

### 3.3 Lists

- **Due now**: every due person, tier 1 first, then most overdue first. [Decided]
- **Everyone**: all people, due or not, with their tier and interval. [Assumed]
- The due list is recalculated each time the app opens or comes back to the foreground. It does not need a manual reload. [Assumed]

### 3.4 Actions

- [Decided] **Contacted** resets the person's timer to now.
- [Assumed] **Contacted** is available for every person, in both lists, not only due ones.
- **Remove** deletes the person. It asks for confirmation first. [Assumed]
- Editing a person after creation: name, tier, and interval. [Decided]

## 4. Mood

[Decided] Mood v2 replaces the six pastel colors. Each day has one emotion and an optional note, and the owner sees how the days feel across a long span.

### 4.1 Setting a day

- Tap a day to open its sheet. Pick one emotion, or clear the day. [Decided] Days can be left blank. [Decided] Blank days are never stored. [Decided]
- The emotions are fixed: happy, excited, proud, calm, tired, anxious, annoyed, sad. Each has one color. [Decided]
- A note is optional and free text, up to 500 characters, for what happened that day. [Decided] Saving an emotion keeps the note already typed; "Save note" saves the note with the emotion as stored. [Assumed]
- The sheet shows "Saved: <emotion>" or "Saved: blank". A save that fails keeps the previous stored state and shows the error until the next successful save. [Assumed]

### 4.2 The grid

- One vertical scrolling grid. Each row is a Sunday-start week, each box is a day. [Decided]
- The grid runs from two months before today to 65 years after today. [Decided] Future days are blank. Today is marked with an outline. [Assumed]
- The header shows how many days are left until the end of the grid. [Decided]
- The grid opens on today. [Assumed]
- Pinch changes the box size smoothly, from very small to large. The row under the fingers stays in place. There are no zoom levels and no averaging. [Decided]
- Very small boxes drop their borders and date numbers so the colors read as one picture. [Assumed]

### 4.3 Stored data

- One row per owner per day, with an emotion and an optional note. The old color column is dropped and its data is deleted. [Decided]

## 5. Reminders

- [Decided] Reminders arrive as phone notifications, even when the app is closed.
- [Decided] Notifications work only after the app is added to the Home Screen (iOS 16.4 or newer). The app explains this when notifications are turned on.
- [Decided] Reminders keep working while the app is unused. The backend is kept awake, so it does not pause from inactivity.
- [Assumed] Each device that turns on notifications is registered separately.
- [Decided] Reminders cover:
  - [Decided] A task session, 10 minutes before it starts.
  - [Decided] New placements are announced. [Assumed] They are batched as one message per scheduler run.
  - [Decided] A person who becomes due, at the contact reminder time on the due day. The default is 19:00, and I can change it in settings. [Decided]
  - [Decided] Today's mood, at 22:00, if today's mood is still blank. Once per day.
  - [Decided] Tasks that become unplaced because they cannot fit by their deadline. They are batched into the same message as new placements, once per scheduler run in which they newly become unplaced.
- [Assumed] "Notifications on" for a device means that device has a push subscription registered. Turning them off removes it.
- [Decided] A daily summary, so I know my day without opening the app: [Decided]
  - In the morning at work start (09:00 by default): on a work day, today's work tasks, plus home tasks too early for the evening summary (lunch); on a day off, all of today's tasks and the people due. [Decided]
  - At 18:30: today's home tasks still ahead and the people due. [Decided] The time is fixed for now. [Assumed]
  - Each list shows its first 3 items and how many more. An empty summary is not sent, and a summary more than 3 hours late is skipped. [Assumed]
  - Fixed events from Google Calendar are not in the summary: the backend has no Google access. [Assumed]
- [Assumed] Each kind of reminder reads its own data. A failed read skips that kind only; the others still go out.
- [Assumed] Reminder times use the time zone the device reports when it registers. The function uses the first registered device's zone for the owner.
- [Assumed] A session reminder is made when the session is 10 minutes or less from its start. Moving the session after that makes a new reminder.
- [Assumed] A due person is reminded once per due date (the first check at or after the reminder time on or after the due moment). Contacting them starts a new cycle.
- [Decided] A task with no deadline that becomes unplaced is not announced separately. Placement keeps retrying on each run, and a successful placement is covered by the normal placement message. Deadline tasks keep the unplaced message.
- [Decided] A reminder is marked sent only after at least one push succeeds. A reminder gets up to 3 attempts (one per run in which it fails), then it is marked failed. Expired device subscriptions are removed.
- [Assumed] The contact reminder time is stored with the work hours settings.

## 6. Today view

- [Decided] Shows today's placed sessions, the people who are due, and today's mood (emotion and note).
- [Assumed] Each session shows its time, task title, and topic, in time order.
- [Assumed] Unplaced and unscheduled tasks are not shown on Today. They are on the Tasks screen.
- [Decided] Sign-in and sign-out already exist. Keep them working.
- [Assumed] Today is the first section on the signed-in screen, above the Tasks screen.
- [Assumed] "Today" is the device's local calendar day. A session is shown when it starts that day.
- [Assumed] Due people use the due rule in 3.2, the same as the Due now list. Someone who became due on an earlier day and was not contacted is still shown.
- [Assumed] Today shows the saved emotion and note for today, or "Not set" when the day is blank.
- [Assumed] Sessions, due people, and mood each load separately. A failed read shows an error in that part; the other parts still show. The stored data is what is shown, not what was attempted.
- [Assumed] Today re-reads when the app comes back to the foreground.

## Out of scope for v1

- Location tracking or background location. "At work" comes from the schedule. [Decided]
- Two-way sync of events the app did not create. [Decided]
- Hourly mood logging. [Decided]
- Learning from my habits to improve scheduling. [Decided]
- A native iOS app. [Decided]
- Calendars I cannot write to (holiday and shared calendars) as categories or for fixed events. [Decided]
- Per-task session length for big tasks. [Assumed]
- Time zones other than the device's. [Decided]

## Changes from the original spec

These are the places where the owner's answers changed or filled in the original text.

| Topic | Original spec | Now | Status |
|---|---|---|---|
| Task type and condition | Kinds Big, Work day, Short fixed item. Work and study tasks placed by work or home | Type (renamed from Kind) keeps the three types. Condition is new and holds only Place: Any, Work, or Home. Work day tasks always have Place = Work | [Decided] |
| Work day | "Any time on a work day"; conditions section limits work tasks to work hours | No time slot. Assigned to a day and summed by duration; about 2 hours left open per day if needed. Lunch does not apply to them | [Decided] |
| Lunch | Not stated | 12:00 to 13:30 is not available work time | [Decided] |
| Big-task spread | "Spread over the time before the deadline" | Spread window = now to the earlier of deadline and now + spread days. No 14-day default when there is no deadline | [Decided] |
| Session length | Not stated | 60 minutes by default; sessions get longer on average if the task doesn't fit | [Decided] |
| Calendar delete | Deleted event marks the task unscheduled | Unscheduled tasks are held out of automatic placement until I reschedule them | [Decided] |
| Topics | Optional, grouped | Optional free text, label only, no grouping | [Decided] |
| Tier intervals | "for example tier 1 every 7 days" | 7, 14, 30 days | [Decided] |
| Contacted action | Resets timer when marking someone contacted | Shown for every person | [Assumed] |
| Zoom-out color | "Combine the blocks below into one color" | Replaced in Mood v2: one emotion per day, no averaging | [Decided] |
| Zoom gesture | Not stated | Pinch to zoom the day grid continuously | [Decided] |
| Week labels | Not stated | Week number; a year can have 53 weeks | [Decided] |
| Time zone | Not stated | Device local time | [Decided] |
| Work day events | No calendar events | A free all-day event on the assigned day | [Decided] |
| Event colors | Not stated | One color for work, one for home | [Decided] |
| Missed tasks and clashes | Sessions stay where they were placed | Undone tasks roll to the next possible day; clashing upcoming sessions are placed again | [Decided] |
| Daily summary | Not stated | Work summary at work start, home summary at 18:30 | [Decided] |
| Text direction | Not stated | Follows the text: Hebrew right to left | [Decided] |
