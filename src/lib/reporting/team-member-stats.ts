import { todayInHoChiMinh } from "./p1-date-presets.ts";
import { isRealCalendarDate } from "./p1-filter.ts";
import type { ReportingFact } from "./p1-reporting.ts";

export interface TeamRosterEntry {
  teamCode: string;
  teamDisplayName: string;
  recruiterKey: string;
  recruiterDisplay: string;
}

export interface TeamMemberStat {
  key: string;
  display: string;
  count: number;
  share: number | null;
  currentZeroStreakDays: number;
  maxZeroStreakDays: number;
  lastRecruitDate: string | null;
  activeDays: number;
  periodDays: number;
  isRosterMember: boolean;
}

export interface TeamMemberSummary {
  totalMembers: number;
  activeHiringMembers: number;
  zeroHiringMembers: number;
  teamTotal: number;
  windowFrom: string | null;
  windowTo: string | null;
  periodDays: number;
  maxCurrentZeroStreakDays: number;
  maxLongestZeroStreakDays: number;
}

const MS_PER_DAY = 86_400_000;

function normalizeMemberKey(value: string | null | undefined): string {
  if (typeof value !== "string") return "";
  return value.normalize("NFC").replace(/\s+/g, " ").trim().toLowerCase();
}

function formatHcmToday(referenceDate?: Date): string {
  const { y, m, d } = todayInHoChiMinh(referenceDate ?? new Date());
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

function parseYmdUtcMs(ymd: string): number {
  const [y, m, d] = ymd.split("-").map(Number);
  return Date.UTC(y, m - 1, d);
}

function formatUtcMsYmd(ms: number): string {
  const dt = new Date(ms);
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, "0")}-${String(dt.getUTCDate()).padStart(2, "0")}`;
}

/**
 * Computes consecutive 0-recruit calendar-day streaks for one member within `[fromDate, toDate]`.
 */
export function computeMemberZeroStreaks(
  activeDates: ReadonlySet<string>,
  fromDate: string,
  toDate: string,
): {
  currentZeroStreakDays: number;
  maxZeroStreakDays: number;
  lastRecruitDate: string | null;
  activeDays: number;
  periodDays: number;
} {
  if (!isRealCalendarDate(fromDate) || !isRealCalendarDate(toDate) || fromDate > toDate) {
    return {
      currentZeroStreakDays: 0,
      maxZeroStreakDays: 0,
      lastRecruitDate: null,
      activeDays: 0,
      periodDays: 0,
    };
  }

  const startMs = parseYmdUtcMs(fromDate);
  const endMs = parseYmdUtcMs(toDate);
  let runningZero = 0;
  let maxZero = 0;
  let activeDays = 0;
  let periodDays = 0;
  let lastRecruitDate: string | null = null;

  for (let ms = startMs; ms <= endMs; ms += MS_PER_DAY) {
    periodDays += 1;
    const dayStr = formatUtcMsYmd(ms);
    if (activeDates.has(dayStr)) {
      runningZero = 0;
      activeDays += 1;
      lastRecruitDate = dayStr;
    } else {
      runningZero += 1;
      if (runningZero > maxZero) {
        maxZero = runningZero;
      }
    }
  }

  return {
    currentZeroStreakDays: runningZero,
    maxZeroStreakDays: maxZero,
    lastRecruitDate,
    activeDays,
    periodDays,
  };
}

export function parseTeamRoster(raw: unknown): TeamRosterEntry[] {
  if (!Array.isArray(raw)) return [];
  const out: TeamRosterEntry[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const row = item as Record<string, unknown>;
    const teamCode = typeof row.team_code === "string" ? row.team_code.trim() : "";
    const teamDisplayName =
      typeof row.team_display_name === "string" ? row.team_display_name.trim() : "";
    const recruiterDisplay =
      typeof row.recruiter_display === "string" ? row.recruiter_display.trim() : "";
    const rawKey =
      typeof row.recruiter_key === "string" ? row.recruiter_key : recruiterDisplay;
    const recruiterKey = normalizeMemberKey(rawKey || recruiterDisplay);
    if (!teamCode || !recruiterKey || !recruiterDisplay) continue;
    out.push({
      teamCode,
      teamDisplayName: teamDisplayName || teamCode,
      recruiterKey,
      recruiterDisplay,
    });
  }
  return out;
}

export function filterRosterByTeamCode(
  roster: readonly TeamRosterEntry[],
  teamCode: string | null,
): TeamRosterEntry[] {
  if (!teamCode) return [];
  return roster.filter((entry) => entry.teamCode === teamCode);
}

/**
 * Builds full team member stats including current team members with 0 hires
 * and consecutive 0-recruit day streaks (current & longest in window).
 */
export function buildTeamMemberStats(input: {
  facts: readonly ReportingFact[];
  roster: readonly TeamRosterEntry[];
  from?: string;
  to?: string;
  providerFilter?: string;
  referenceDate?: Date;
}): {
  members: TeamMemberStat[];
  summary: TeamMemberSummary;
} {
  const { facts, roster, from, to, providerFilter, referenceDate } = input;
  const memberAcc = new Map<
    string,
    {
      key: string;
      display: string;
      count: number;
      activeDates: Set<string>;
      isRosterMember: boolean;
    }
  >();

  let minFactDate: string | null = null;
  let maxFactDate: string | null = null;

  if (providerFilter !== "vendor") {
    for (const entry of roster) {
      const key = normalizeMemberKey(entry.recruiterKey || entry.recruiterDisplay);
      if (!key) continue;
      if (!memberAcc.has(key)) {
        memberAcc.set(key, {
          key,
          display: entry.recruiterDisplay.trim(),
          count: 0,
          activeDates: new Set<string>(),
          isRosterMember: true,
        });
      }
    }
  }

  for (const fact of facts) {
    const key = normalizeMemberKey(fact.recruiter_key || fact.recruiter_display);
    if (!key) continue;
    const display =
      (typeof fact.recruiter_display === "string" ? fact.recruiter_display.trim() : "") || key;
    let entry = memberAcc.get(key);
    if (!entry) {
      entry = {
        key,
        display,
        count: 0,
        activeDates: new Set<string>(),
        isRosterMember: false,
      };
      memberAcc.set(key, entry);
    }

    const cnt = Number(fact.recruited_count ?? 0);
    if (cnt > 0) {
      entry.count += cnt;
      if (isRealCalendarDate(fact.business_date)) {
        entry.activeDates.add(fact.business_date);
        if (minFactDate === null || fact.business_date < minFactDate) {
          minFactDate = fact.business_date;
        }
        if (maxFactDate === null || fact.business_date > maxFactDate) {
          maxFactDate = fact.business_date;
        }
      }
    }
  }

  const todayVn = formatHcmToday(referenceDate);
  const explicitFrom = from && isRealCalendarDate(from) ? from : null;
  const explicitTo = to && isRealCalendarDate(to) ? to : null;
  const effectiveFrom = explicitFrom ?? minFactDate;
  const rawTo = explicitTo ?? maxFactDate;
  const effectiveTo = rawTo && rawTo > todayVn ? todayVn : rawTo;

  const hasValidWindow =
    effectiveFrom !== null &&
    effectiveTo !== null &&
    isRealCalendarDate(effectiveFrom) &&
    isRealCalendarDate(effectiveTo) &&
    effectiveFrom <= effectiveTo;

  const teamTotal = Array.from(memberAcc.values()).reduce((sum, item) => sum + item.count, 0);

  const members: TeamMemberStat[] = Array.from(memberAcc.values()).map((item) => {
    const streak = hasValidWindow
      ? computeMemberZeroStreaks(item.activeDates, effectiveFrom, effectiveTo)
      : {
          currentZeroStreakDays: 0,
          maxZeroStreakDays: 0,
          lastRecruitDate:
            item.activeDates.size > 0
              ? Array.from(item.activeDates).sort().at(-1) ?? null
              : null,
          activeDays: item.activeDates.size,
          periodDays: 0,
        };
    return {
      key: item.key,
      display: item.display,
      count: item.count,
      share: teamTotal > 0 ? item.count / teamTotal : item.isRosterMember ? 0 : null,
      currentZeroStreakDays: streak.currentZeroStreakDays,
      maxZeroStreakDays: streak.maxZeroStreakDays,
      lastRecruitDate: streak.lastRecruitDate,
      activeDays: streak.activeDays,
      periodDays: streak.periodDays,
      isRosterMember: item.isRosterMember,
    };
  });

  members.sort((a, b) => {
    if (b.count !== a.count) return b.count - a.count;
    if (a.currentZeroStreakDays !== b.currentZeroStreakDays) {
      return a.currentZeroStreakDays - b.currentZeroStreakDays;
    }
    return a.display.localeCompare(b.display, "vi");
  });

  const activeHiringMembers = members.filter((m) => m.count > 0).length;
  const zeroHiringMembers = members.filter((m) => m.count === 0).length;
  const periodDays = members[0]?.periodDays ?? (hasValidWindow
    ? Math.round((parseYmdUtcMs(effectiveTo) - parseYmdUtcMs(effectiveFrom)) / MS_PER_DAY) + 1
    : 0);
  const maxCurrentZeroStreakDays = members.reduce(
    (maxVal, m) => Math.max(maxVal, m.currentZeroStreakDays),
    0,
  );
  const maxLongestZeroStreakDays = members.reduce(
    (maxVal, m) => Math.max(maxVal, m.maxZeroStreakDays),
    0,
  );

  return {
    members,
    summary: {
      totalMembers: members.length,
      activeHiringMembers,
      zeroHiringMembers,
      teamTotal,
      windowFrom: hasValidWindow ? effectiveFrom : null,
      windowTo: hasValidWindow ? effectiveTo : null,
      periodDays,
      maxCurrentZeroStreakDays,
      maxLongestZeroStreakDays,
    },
  };
}
