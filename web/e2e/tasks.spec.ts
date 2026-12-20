import { expect, test } from "@playwright/test";
import { fixClock, serveGoogle, serveTable, signIn, taskDefaults, taskRow, type Row } from "./helpers";

test("placed sessions show; a session can be moved; unschedule holds; Schedule releases the hold", async ({ page }) => {
  await signIn(page);
  await fixClock(page);
  const tasks = [taskRow({ id: "pay", title: "Pay rent", duration_min: 20 })];
  const sessions: Row[] = [];
  const googleEvents: Row[] = [];
  await serveTable(page, "tasks", tasks);
  await serveTable(page, "sessions", sessions);
  await serveTable(page, "work_settings", []);
  await serveTable(page, "reminders", []);
  await serveGoogle(page, googleEvents);

  await page.goto("/");
  await page.getByRole("tab", { name: "Tasks", exact: true }).click();
  const item = page.getByRole("listitem").filter({ hasText: "Pay rent" });
  await expect(item).toContainText("Placed");
  await expect(page.getByRole("status")).toContainText('Placed "Pay rent": 1 session.');
  expect(sessions).toHaveLength(1);

  // Move the session to 10:00.
  await item.locator("summary").click(); // placement times are collapsed by default
  await item.getByRole("button", { name: /Move session/ }).click();
  await item.getByLabel("New start").fill("2026-10-12T10:00");
  await item.getByRole("button", { name: "Save time" }).click();
  await expect(item.getByRole("button", { name: /Move session/ })).toHaveCount(1);
  expect(sessions[0]?.start_at).toBe(new Date(2026, 9, 12, 10, 0).toISOString());
  expect(sessions[0]?.end_at).toBe(new Date(2026, 9, 12, 10, 20).toISOString());
  // A session I move is pinned in Google, so the clash check leaves it where I put it.
  expect((googleEvents[0]?.extendedProperties as { private: Record<string, string> }).private.pinned).toBe("1");

  // Unschedule removes the session and holds the task out of automatic placement.
  await item.getByRole("button", { name: "Unschedule" }).click();
  await expect(item).toContainText("Unscheduled");
  await expect(item.getByRole("button", { name: /Move session/ })).toHaveCount(0);
  await expect.poll(() => sessions.length).toBe(0);

  // Schedule releases the hold, so the task is placed again.
  await item.getByRole("button", { name: "Schedule" }).click();
  await expect(item).toContainText("Placed");
  expect(sessions).toHaveLength(1);

  // Delete asks first, then removes the task. The database cascades its sessions (0005), which this stub does not model.
  await item.getByRole("button", { name: "Delete task" }).click();
  await item.getByRole("button", { name: "Yes, delete" }).click();
  await expect(page.getByRole("listitem").filter({ hasText: "Pay rent" })).toHaveCount(0);
});

test("a big task is placed as several sessions; tasks stay in deadline order; edits save", async ({ page }) => {
  await signIn(page);
  await fixClock(page);
  const tasks = [
    taskRow({ id: "pay", title: "Pay rent", duration_min: 20 }),
    taskRow({ id: "report", title: "Write report", type: "big", duration_min: 300, topic: "Work", deadline: "2026-10-20T17:00:00.000Z", spread_days: 5 }),
  ];
  const sessions: Row[] = [];
  const googleEvents: Row[] = [];
  await serveTable(page, "tasks", tasks, { defaults: taskDefaults });
  await serveTable(page, "sessions", sessions);
  await serveTable(page, "work_settings", []);
  await serveTable(page, "reminders", []);
  await serveGoogle(page, googleEvents);

  await page.goto("/");
  await page.getByRole("tab", { name: "Tasks", exact: true }).click();
  await expect(page.getByRole("listitem").nth(0)).toContainText("Write report");
  await expect(page.getByRole("listitem").nth(1)).toContainText("Pay rent");
  expect(sessions.filter((s) => s.task_id === "report")).toHaveLength(5);

  // Add a big task over two days: two sessions of an hour each. The form opens in a sheet from New.
  await page.getByRole("button", { name: "New", exact: true }).click();
  const addForm = page.getByRole("form", { name: "Add task" });
  await addForm.getByLabel("Title").fill("Plan trip");
  await addForm.getByRole("radio", { name: "Big" }).click();
  await addForm.getByLabel("Hours").fill("2");
  await addForm.getByLabel("Spread over (days)").fill("2");
  await addForm.getByRole("button", { name: "Add task" }).click();
  const planItem = page.getByRole("listitem").filter({ hasText: "Plan trip" });
  // Each pill is its own element, so check them separately.
  await expect(planItem).toContainText("Big");
  await expect(planItem).toContainText("2 days");
  await expect(planItem).toContainText("Placed");
  await expect(page.getByRole("status").filter({ hasText: "Plan trip" })).toContainText("2 sessions");
  await planItem.locator("summary").click();
  await expect(planItem.getByRole("button", { name: /Move session/ })).toHaveCount(2);

  // Edit the title of an existing task.
  const payItem = page.getByRole("listitem").filter({ hasText: "Pay rent" });
  await payItem.getByRole("button", { name: "Edit" }).click();
  // The edit form opens in a sheet named Edit task.
  const editForm = page.getByRole("form", { name: "Edit task" });
  // The stored 20 minutes shows as 0 h 20 min.
  await expect(editForm.getByLabel("Hours")).toHaveValue("0");
  await expect(editForm.getByLabel("Minutes")).toHaveValue("20");
  await editForm.getByLabel("Title").fill("Pay rent now");
  await editForm.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByRole("listitem").filter({ hasText: "Pay rent now" })).toBeVisible();
});

test("a failed save is shown and the list keeps the stored state", async ({ page }) => {
  await signIn(page);
  await fixClock(page);
  const tasks = [taskRow({ title: "Existing" })];
  await serveTable(page, "tasks", tasks, { defaults: taskDefaults, failWrites: true });
  await serveTable(page, "sessions", []);
  await serveTable(page, "work_settings", []);
  await serveTable(page, "reminders", []);
  await serveGoogle(page, []);

  await page.goto("/");
  await page.getByRole("tab", { name: "Tasks", exact: true }).click();
  await expect(page.getByRole("listitem").filter({ hasText: "Existing" })).toBeVisible();

  await page.getByRole("button", { name: "New", exact: true }).click();
  const addForm = page.getByRole("form", { name: "Add task" });
  await addForm.getByLabel("Title").fill("Will not save");
  await addForm.getByLabel("Minutes").fill("30");
  await addForm.getByRole("button", { name: "Add task" }).click();

  await expect(page.getByRole("alert")).toContainText("Could not save task: new row violates row-level security policy");
  await expect(page.getByRole("listitem").filter({ hasText: "Will not save" })).toHaveCount(0);
  await expect(page.getByRole("listitem")).toHaveCount(1);
});

test("Refresh places new tasks and reloads the stored list", async ({ page }) => {
  await signIn(page);
  await fixClock(page);
  const tasks: Row[] = [];
  const sessions: Row[] = [];
  await serveTable(page, "tasks", tasks);
  await serveTable(page, "sessions", sessions);
  await serveTable(page, "work_settings", []);
  await serveGoogle(page, []);

  await page.goto("/");
  await page.getByRole("tab", { name: "Tasks", exact: true }).click();
  await expect(page.getByText("Pay rent")).toHaveCount(0);

  tasks.push(taskRow({ id: "pay", title: "Pay rent", duration_min: 20 }));
  await page.getByRole("button", { name: "Refresh", exact: true }).click();
  await expect(page.getByRole("listitem").filter({ hasText: "Pay rent" })).toContainText("Placed");
  expect(sessions).toHaveLength(1);
});

test("each tab has a URL; back and reload keep the open tab", async ({ page }) => {
  await signIn(page);
  await fixClock(page);
  await serveTable(page, "tasks", []);
  await serveTable(page, "sessions", []);
  await serveTable(page, "work_settings", []);
  await serveGoogle(page, []);

  await page.goto("/#/tasks");
  const tasksTab = page.getByRole("tab", { name: "Tasks", exact: true });
  await expect(tasksTab).toHaveAttribute("aria-selected", "true");

  await page.getByRole("tab", { name: "People", exact: true }).click();
  await expect(page).toHaveURL(/#\/people$/);
  await page.goBack();
  await expect(page).toHaveURL(/#\/tasks$/);
  await expect(tasksTab).toHaveAttribute("aria-selected", "true");

  await page.reload();
  await expect(tasksTab).toHaveAttribute("aria-selected", "true");
});

test("Done removes the task's events and sessions and moves it to the Completed drawer; Reopen brings it back", async ({ page }) => {
  await signIn(page);
  await fixClock(page);
  const sessions: Row[] = [];
  const googleEvents: Row[] = [];
  await serveTable(page, "tasks", [taskRow({ id: "pay", title: "Pay rent", duration_min: 20 })]);
  await serveTable(page, "sessions", sessions);
  await serveTable(page, "work_settings", []);
  await serveTable(page, "reminders", []);
  await serveGoogle(page, googleEvents);

  await page.goto("/#/tasks");
  const active = page.getByRole("listitem").filter({ hasText: "Pay rent" }).first();
  await expect(active).toContainText("Placed");
  expect(googleEvents).toHaveLength(1);

  await active.getByRole("button", { name: "Mark done: Pay rent" }).click();
  const drawer = page.locator("details.done-drawer");
  await expect(drawer.locator("summary")).toHaveText("Completed (1)");
  await expect(page.locator("li.task:not(.done-item)").filter({ hasText: "Pay rent" })).toHaveCount(0);
  // The change shows before the save finishes, so wait for the mock state to catch up.
  await expect.poll(() => googleEvents.length).toBe(0);
  await expect.poll(() => sessions.length).toBe(0);

  await drawer.locator("summary").click();
  await drawer.getByRole("listitem").filter({ hasText: "Pay rent" }).getByRole("button", { name: "Reopen" }).click();
  await expect(drawer).toHaveCount(0);
  await expect(page.getByRole("listitem").filter({ hasText: "Pay rent" }).first()).toContainText("Placed");
});

test("opening Tasks rolls over yesterday's task, moves a clashing session, and colors calendar events", async ({ page }) => {
  await signIn(page);
  await fixClock(page); // Monday 12 October 2026, 08:00
  const iso = (day: number, hour: number, minute = 0) => new Date(2026, 9, day, hour, minute).toISOString();
  const tasks = [
    taskRow({ id: "bank", title: "Call bank", duration_min: 30 }),
    taskRow({ id: "shop", title: "קניות לבית", duration_min: 60, condition_place: "home" }),
    taskRow({ id: "reports", title: "Reports", type: "work_day", condition_place: "work", duration_min: 120 }),
  ];
  const sessions: Row[] = [
    // Not done yesterday (Sunday), so it rolls over.
    { id: "s-bank", task_id: "bank", start_at: iso(11, 18), end_at: iso(11, 18, 30), calendar_event_id: "e-bank" },
    // Tonight at 20:00, but a dinner was added in Google from 19:30 to 21:00.
    { id: "s-shop", task_id: "shop", start_at: iso(12, 20), end_at: iso(12, 21), calendar_event_id: "e-shop" },
  ];
  const googleEvents: Row[] = [
    { id: "e-bank", summary: "Call bank", start: { dateTime: iso(11, 18) }, end: { dateTime: iso(11, 18, 30) }, extendedProperties: { private: { taskId: "bank" } } },
    { id: "e-shop", summary: "קניות לבית", start: { dateTime: iso(12, 20) }, end: { dateTime: iso(12, 21) }, extendedProperties: { private: { taskId: "shop" } } },
    { id: "e-dinner", summary: "Dinner", start: { dateTime: iso(12, 19, 30) }, end: { dateTime: iso(12, 21) } },
  ];
  await serveTable(page, "tasks", tasks, { defaults: taskDefaults });
  await serveTable(page, "sessions", sessions);
  await serveTable(page, "work_settings", []);
  await serveTable(page, "reminders", []);
  await serveGoogle(page, googleEvents);
  // One writable calendar, so the dinner counts as busy time.
  await page.route("https://www.googleapis.com/calendar/v3/users/me/calendarList**", (route) =>
    route.fulfill({ json: { items: [{ id: "primary", summary: "Me", accessRole: "owner" }] } }),
  );

  await page.goto("/");
  await page.getByRole("tab", { name: "Tasks", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: 'Placed "Call bank"' })).toBeVisible();

  // Yesterday's event is gone; the task has a new session from today on, on a work-colored event.
  await expect.poll(() => googleEvents.some((e) => e.id === "e-bank")).toBe(false);
  const bank = sessions.find((s) => s.task_id === "bank")!;
  expect(Date.parse(bank.start_at as string)).toBeGreaterThanOrEqual(Date.parse(iso(12, 8)));
  expect(googleEvents.find((e) => e.id === bank.calendar_event_id)?.colorId).toBe("9");

  // The clashing home session moved off the dinner and is home-colored.
  const shop = sessions.find((s) => s.task_id === "shop")!;
  expect(shop.id).not.toBe("s-shop");
  const [start, end] = [Date.parse(shop.start_at as string), Date.parse(shop.end_at as string)];
  expect(start >= Date.parse(iso(12, 21)) || end <= Date.parse(iso(12, 19, 30))).toBe(true);
  expect(googleEvents.find((e) => e.id === shop.calendar_event_id)?.colorId).toBe("6");

  // The Work day task is now on the calendar as a free all-day event on its day.
  const reports = googleEvents.find((e) => e.summary === "Reports")!;
  expect(reports.start).toEqual({ date: "2026-10-12" });
  expect(reports.transparency).toBe("transparent");

  // The Hebrew title reads right to left.
  await expect(page.locator(".task-title", { hasText: "קניות לבית" })).toHaveJSProperty("dir", "auto");
});

test("a big task's past session can be marked as not happened, and its time is placed again", async ({ page }) => {
  await signIn(page);
  await fixClock(page); // Monday 12 October 2026, 08:00
  const iso = (day: number, hour: number) => new Date(2026, 9, day, hour).toISOString();
  const tasks = [taskRow({ id: "thesis", title: "Thesis", type: "big", duration_min: 180, spread_days: 5 })];
  const sessions: Row[] = [
    { id: "s1", task_id: "thesis", start_at: iso(10, 18), end_at: iso(10, 19), calendar_event_id: "e1" },
    { id: "s2", task_id: "thesis", start_at: iso(11, 18), end_at: iso(11, 19), calendar_event_id: "e2" },
    { id: "s3", task_id: "thesis", start_at: iso(14, 18), end_at: iso(14, 19), calendar_event_id: "e3" },
  ];
  const googleEvents: Row[] = sessions.map((s) => ({
    id: s.calendar_event_id,
    summary: "Thesis",
    start: { dateTime: s.start_at },
    end: { dateTime: s.end_at },
    extendedProperties: { private: { taskId: "thesis" } },
  }));
  await serveTable(page, "tasks", tasks, { defaults: taskDefaults });
  await serveTable(page, "sessions", sessions);
  await serveTable(page, "work_settings", []);
  await serveTable(page, "reminders", []);
  await serveGoogle(page, googleEvents);

  await page.goto("/");
  await page.getByRole("tab", { name: "Tasks", exact: true }).click();
  const item = page.getByRole("listitem").filter({ hasText: "Thesis" });
  await item.locator("summary").click();
  await expect(item.locator("summary")).toContainText("3 sessions, 2 happened");
  await expect(item.getByText("Happened", { exact: true })).toHaveCount(2);

  // Sunday's session did not happen: it and its event go, and its hour is placed again from now on.
  await item.getByRole("button", { name: /Didn't happen: .*Sun/ }).click();
  await expect.poll(() => googleEvents.some((e) => e.id === "e2")).toBe(false);
  await expect.poll(() => sessions.some((s) => s.id === "s2")).toBe(false);
  await expect.poll(() => sessions.length).toBe(3);
  const again = sessions.find((s) => !["s1", "s3"].includes(s.id as string))!;
  expect(Date.parse(again.start_at as string)).toBeGreaterThanOrEqual(Date.parse(iso(12, 8)));
  expect(new Date(again.start_at as string).getDate()).not.toBe(14); // not on a day the task already uses
  expect(googleEvents.some((e) => e.id === again.calendar_event_id)).toBe(true);
  await expect(page.getByRole("status").filter({ hasText: 'Placed "Thesis"' })).toBeVisible();
});
