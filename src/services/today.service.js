import { appDay } from "../lib/diary-day.js";
import { dateOnlyToDate, toDateOnly, monthStartOf, addMonths } from "../lib/date-only.js";
import { notFound } from "../lib/input-rules.js";
import {
  serializeHabit,
  serializeSchedule,
  serializeCheckIn,
} from "./habit.service.js";
import { serializeTask } from "./task.service.js";
import { serializeJournalEntry } from "./journal.service.js";

const MAX_HIGHLIGHT_MILESTONES = 5;

function serializeTodayTask(task) {
  return {
    ...serializeTask(task),
    goalTitle: task.goal?.title ?? null,
    milestoneTitle: task.milestone?.title ?? null,
  };
}

function serializeTodayMilestone(milestone) {
  return {
    id: milestone.id,
    goalId: milestone.goalId,
    goalTitle: milestone.goal?.title ?? null,
    title: milestone.title,
    description: milestone.description ?? null,
    dueDate: toDateOnly(milestone.dueDate),
  };
}

export class TodayService {
  constructor(habitRepo, goalRepo, journalRepo, authRepo, { now = () => new Date() } = {}) {
    this.habitRepo = habitRepo;
    this.goalRepo = goalRepo;
    this.journalRepo = journalRepo;
    this.authRepo = authRepo;
    this.now = now;
  }

  async getToday(userId) {
    const user = await this.authRepo.findUserById(userId);
    if (!user) throw notFound("User not found.");
    const today = appDay(this.now(), user.timezone);
    const todayDate = dateOnlyToDate(today);
    const monthStart = dateOnlyToDate(monthStartOf(today));
    const nextMonthStart = dateOnlyToDate(addMonths(monthStartOf(today), 1));
    const take = MAX_HIGHLIGHT_MILESTONES;

    const [
      habits,
      tasks,
      journalEntry,
      milestonesTotal,
      milestonesCompleted,
      overdueMilestones,
      dueTodayMilestones,
      upcomingMilestones,
    ] = await Promise.all([
      this.habitRepo.listHabitsForToday(userId, {
        day: todayDate,
        monthStart,
        nextMonthStart,
      }),
      this.goalRepo.listDueTasksForToday(userId, { day: todayDate }),
      this.journalRepo.findEntryForUser(userId, todayDate),
      this.goalRepo.countActiveGoalMilestones(userId),
      this.goalRepo.countActiveGoalMilestones(userId, { completed: true }),
      this.goalRepo.listOverdueMilestonesForUser(userId, { day: todayDate, take }),
      this.goalRepo.listMilestonesDueOnForUser(userId, { day: todayDate, take }),
      this.goalRepo.listUpcomingMilestonesForUser(userId, { day: todayDate, take }),
    ]);

    const expected = [];
    for (const habit of habits) {
      const schedules = [...(habit.schedules || [])].sort((a, b) => {
        const ad = toDateOnly(a.effectiveFrom);
        const bd = toDateOnly(b.effectiveFrom);
        return ad < bd ? 1 : ad > bd ? -1 : 0;
      });
      const currentSchedule = schedules[0];
      if (!currentSchedule || currentSchedule.paused) continue;

      const monthCheckIns = Array.isArray(habit.checkIns) ? habit.checkIns : [];
      const todayCheckIn = monthCheckIns.find((row) => toDateOnly(row.day) === today) || null;
      const skipsUsed = monthCheckIns.filter((row) => row.status === "skipped").length;
      const limit = currentSchedule.skipsPerMonth;

      const serialized = serializeHabit({ ...habit, months: [] }, { day: today });
      delete serialized.months;
      expected.push({
        ...serialized,
        currentSchedule: serializeSchedule(currentSchedule),
        todayCheckIn: serializeCheckIn(todayCheckIn),
        expected: true,
        skipBudget: {
          month: today.slice(0, 7),
          limit,
          used: skipsUsed,
          remaining: Math.max(limit - skipsUsed, 0),
        },
      });
    }

    const doneToday = expected.filter((h) => h.todayCheckIn?.status === "done").length;
    const skippedToday = expected.filter((h) => h.todayCheckIn?.status === "skipped").length;

    return {
      diaryDay: today,
      timezone: user.timezone,
      habits: expected,
      tasks: tasks.map(serializeTodayTask),
      journalEntry: serializeJournalEntry(journalEntry),
      highlights: {
        habits: {
          expected: expected.length,
          done: doneToday,
          skipped: skippedToday,
        },
        milestones: {
          total: milestonesTotal,
          completed: milestonesCompleted,
          overdue: overdueMilestones.map(serializeTodayMilestone),
          dueToday: dueTodayMilestones.map(serializeTodayMilestone),
          upcoming: upcomingMilestones.map(serializeTodayMilestone),
        },
      },
    };
  }
}
