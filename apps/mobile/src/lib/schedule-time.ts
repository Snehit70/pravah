import { getLocalDateString } from "./dates";

export const MINUTES_PER_DAY = 24 * 60;
export const TIME_STRIP_STEP = 5;

export type ScheduleTimeDraft = {
  hour: string;
  minute: string;
  period: "AM" | "PM";
};

export function timeOfDay(date: Date) {
  return date.getHours() * 60 + date.getMinutes();
}

export function toScheduleTime(minutes: number) {
  const hour = Math.floor(minutes / 60);
  return `${String(hour).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
}

export function timeDraftFromMinutes(minutes: number): ScheduleTimeDraft {
  const hour = Math.floor(minutes / 60);
  return {
    hour: String(hour % 12 || 12),
    minute: String(minutes % 60).padStart(2, "0"),
    period: hour < 12 ? "AM" : "PM",
  };
}

export function openTimeDraft(time: string): ScheduleTimeDraft {
  const parts = /^(\d{1,2}):([0-5]\d)$/.exec(time);
  if (parts && Number(parts[1]) < 24) {
    return timeDraftFromMinutes(Number(parts[1]) * 60 + Number(parts[2]));
  }
  return { hour: "", minute: "", period: "AM" };
}

/** Empty clears the time. Null means the draft has an incomplete or invalid value. */
export function readTimeDraft({ hour, minute, period }: ScheduleTimeDraft): string | null {
  if (!hour && !minute) return "";
  if (!/^(0?[1-9]|1[0-2])$/.test(hour) || !/^[0-5]?\d$/.test(minute)) return null;
  const hour24 = Number(hour) % 12 + (period === "PM" ? 12 : 0);
  return toScheduleTime(hour24 * 60 + Number(minute));
}

export function snapTimeStrip(position: number, width: number) {
  const minutes = Math.round((position / width) * MINUTES_PER_DAY / TIME_STRIP_STEP) * TIME_STRIP_STEP;
  return Math.max(0, Math.min(MINUTES_PER_DAY - TIME_STRIP_STEP, minutes));
}

export function getTimeShortcuts(deadline: string, now: Date) {
  const today = getLocalDateString(now);
  if (deadline < today) return [];
  if (deadline > today) {
    return [{ label: "Morning", minutes: 9 * 60 }, { label: "Afternoon", minutes: 13 * 60 }];
  }

  // Use local dates for the cutoff and keep the shortcuts on the chosen day.
  const halfHour = new Date(now);
  halfHour.setMinutes(Math.floor(now.getMinutes() / 30) * 30 + 30, 0, 0);
  const oneHour = new Date(now.getTime() + 60 * 60_000);
  return [
    { label: "Next half hour", date: halfHour },
    { label: "In 1 hour", date: oneHour },
  ].filter(({ date }) => getLocalDateString(date) === deadline && timeOfDay(date) > timeOfDay(now))
    .map(({ label, date }) => ({ label, minutes: timeOfDay(date) }));
}
