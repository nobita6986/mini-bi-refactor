import {
  normalizePayrollAliasKey,
  WORKDAY_JOIN_LEAVE_TOLERANCE_DAYS,
  WORKDAY_TIER1_AUTO_THRESHOLD,
  WORKDAY_TIER1_MARGIN_THRESHOLD,
  WORKDAY_TIER1_MAX_CANDIDATES,
  type ParsedPayrollRow,
  type Tier1MatchCandidateSummary,
  type Tier1MatchSignal,
  type Tier1RowMatchResult,
  type Tier1WorkerCandidate,
  type Tier1WorkerEpisode,
  type WorkdayMatchTier,
} from "./contract.ts";

function parseIsoDateUtcMs(iso: string | null | undefined): number | null {
  if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return null;
  const ms = Date.parse(`${iso}T00:00:00Z`);
  return Number.isFinite(ms) ? ms : null;
}

function absDaysDiff(a: string | null | undefined, b: string | null | undefined): number | null {
  const ma = parseIsoDateUtcMs(a);
  const mb = parseIsoDateUtcMs(b);
  if (ma === null || mb === null) return null;
  return Math.round(Math.abs(ma - mb) / 86_400_000);
}

function sortTokens(norm: string): string {
  return norm.split(" ").filter(Boolean).sort().join(" ");
}

function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  const la = a.length;
  const lb = b.length;
  if (la === 0) return lb;
  if (lb === 0) return la;
  if (Math.abs(la - lb) > 4) return Math.abs(la - lb);

  const prev = new Array<number>(lb + 1);
  const curr = new Array<number>(lb + 1);
  for (let j = 0; j <= lb; j += 1) prev[j] = j;

  for (let i = 1; i <= la; i += 1) {
    curr[0] = i;
    const ca = a.charCodeAt(i - 1);
    for (let j = 1; j <= lb; j += 1) {
      const cost = ca === b.charCodeAt(j - 1) ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    for (let j = 0; j <= lb; j += 1) prev[j] = curr[j];
  }
  return prev[lb];
}

function scoreNameMatch(
  row: Pick<ParsedPayrollRow, "worker_name_norm" | "worker_name_clean">,
  candNorm: string,
): { points: number; signal: Tier1MatchSignal | null; similarForCccd: boolean } {
  if (!candNorm) return { points: 0, signal: null, similarForCccd: false };
  const primaryNorm = row.worker_name_norm;
  const cleanNorm = normalizePayrollAliasKey(row.worker_name_clean);
  const variants = primaryNorm && cleanNorm !== primaryNorm ? [primaryNorm, cleanNorm] : [primaryNorm];

  for (const v of variants) {
    if (!v) continue;
    if (v === candNorm) {
      return { points: 45, signal: "NAME_EXACT", similarForCccd: true };
    }
  }
  const candSorted = sortTokens(candNorm);
  for (const v of variants) {
    if (!v) continue;
    if (sortTokens(v) === candSorted) {
      return { points: 40, signal: "NAME_TOKEN_EXACT", similarForCccd: true };
    }
  }
  for (const v of variants) {
    if (!v) continue;
    const maxLen = Math.max(v.length, candNorm.length);
    const dist = levenshtein(v, candNorm);
    const similarity = maxLen > 0 ? 1 - dist / maxLen : 0;
    if ((dist <= 2 && maxLen >= 6) || similarity >= 0.82) {
      return { points: 30, signal: "NAME_FUZZY", similarForCccd: true };
    }
  }
  return { points: 0, signal: null, similarForCccd: false };
}

function episodeMatchesProject(ep: Tier1WorkerEpisode, projectId: string): boolean {
  return (
    ep.project_id === projectId ||
    ep.loan_to_project_id === projectId ||
    ep.home_project_id === projectId
  );
}

function isLoanEpisodeForProject(ep: Tier1WorkerEpisode, projectId: string): boolean {
  return (
    ep.episode_type === "TEMPORARY_LOAN" ||
    (ep.loan_to_project_id !== null &&
      ep.loan_to_project_id !== undefined &&
      ep.loan_to_project_id === projectId) ||
    (ep.home_project_id !== null &&
      ep.home_project_id !== undefined &&
      ep.home_project_id === projectId &&
      ep.project_id !== projectId)
  );
}

function getCandidateProjectAttendanceDates(
  candidate: Tier1WorkerCandidate,
  projectId: string,
): readonly string[] {
  const byProject = candidate.checkin_dates_by_project?.[projectId];
  if (byProject && byProject.length > 0) return byProject;
  return candidate.attendance_dates ?? [];
}

function sanitizeMaskedCccd(value: string | null | undefined): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  // Never leak raw 9/12 digit CCCD even if caller accidentally passed one
  if (/^\d{9,12}$/.test(trimmed)) return `***${trimmed.slice(-4)}`;
  return trimmed;
}

type ScoredCandidate = Tier1MatchCandidateSummary & {
  has_cccd_name_mismatch: boolean;
  matched_via_temporary_loan: boolean;
  matched_via_borrowed_id: boolean;
};

function scoreCandidateForRow(
  row: ParsedPayrollRow,
  candidate: Tier1WorkerCandidate,
  candNorm: string,
): ScoredCandidate | null {
  if (!row.project_id) return null;
  const matchingEpisodes = candidate.episodes.filter((ep) =>
    episodeMatchesProject(ep, row.project_id as string),
  );
  if (matchingEpisodes.length === 0) return null;

  const ownNameMatch = scoreNameMatch(row, candNorm);
  const ownCccdHashMatch =
    Boolean(row.extracted_cccd_hash) &&
    Boolean(candidate.national_id_hash) &&
    row.extracted_cccd_hash === candidate.national_id_hash;

  let best: ScoredCandidate | null = null;
  const attendanceDates = getCandidateProjectAttendanceDates(candidate, row.project_id);

  for (const ep of matchingEpisodes) {
    const isBorrowedEpisode = ep.is_borrowed_id === true;
    const borrowedHolderName =
      isBorrowedEpisode && typeof ep.borrowed_holder_full_name === "string"
        ? ep.borrowed_holder_full_name.trim()
        : "";
    const borrowedNameNorm = borrowedHolderName
      ? normalizePayrollAliasKey(borrowedHolderName)
      : "";
    const borrowedNameMatch = borrowedNameNorm
      ? scoreNameMatch(row, borrowedNameNorm)
      : { points: 0, signal: null, similarForCccd: false };
    const borrowedCccdHashMatch =
      isBorrowedEpisode &&
      Boolean(row.extracted_cccd_hash) &&
      Boolean(ep.borrowed_holder_cccd_hash) &&
      row.extracted_cccd_hash === ep.borrowed_holder_cccd_hash;

    // Exclude totally unrelated episodes with neither own nor borrowed name/CCCD match
    if (
      ownNameMatch.points === 0 &&
      !ownCccdHashMatch &&
      borrowedNameMatch.points === 0 &&
      !borrowedCccdHashMatch
    ) {
      continue;
    }

    const useBorrowedMatch =
      isBorrowedEpisode &&
      (borrowedCccdHashMatch || borrowedNameMatch.points > ownNameMatch.points);

    let score = 0;
    const signals: Tier1MatchSignal[] = [];
    let hasCccdNameMismatch = false;

    if (useBorrowedMatch) {
      const effNameMatch =
        borrowedNameMatch.points >= ownNameMatch.points ? borrowedNameMatch : ownNameMatch;
      score = effNameMatch.points;
      if (effNameMatch.signal) signals.push(effNameMatch.signal);
      signals.push("BORROWED_ID_MATCH");

      if (borrowedCccdHashMatch || ownCccdHashMatch) {
        if (effNameMatch.similarForCccd) {
          score += 40;
          signals.push("CCCD_HASH_MATCH");
        } else {
          score += 25;
          signals.push("CCCD_NAME_MISMATCH");
          hasCccdNameMismatch = true;
        }
      }
    } else {
      score = ownNameMatch.points;
      if (ownNameMatch.signal) signals.push(ownNameMatch.signal);

      if (ownCccdHashMatch) {
        if (ownNameMatch.similarForCccd) {
          score += 40;
          signals.push("CCCD_HASH_MATCH");
        } else {
          score += 25;
          signals.push("CCCD_NAME_MISMATCH");
          hasCccdNameMismatch = true;
        }
      }
    }

    const viaLoan = isLoanEpisodeForProject(ep, row.project_id);
    score += 15;
    signals.push(viaLoan ? "TEMPORARY_LOAN_MATCH" : "PROJECT_EPISODE_MATCH");

    const epRecruiter = ep.recruiter_user_id ?? ep.recruiter_id ?? null;
    if (row.resolved_recruiter_user_id && epRecruiter) {
      if (row.resolved_recruiter_user_id === epRecruiter) {
        score += 20;
        signals.push("RECRUITER_MATCH");
      } else {
        score -= 15;
        signals.push("RECRUITER_MISMATCH");
      }
    }

    if (row.join_date && ep.join_date) {
      const diff = absDaysDiff(row.join_date, ep.join_date);
      if (diff !== null && diff <= WORKDAY_JOIN_LEAVE_TOLERANCE_DAYS) {
        score += diff === 0 ? 12 : 10;
        signals.push("JOIN_DATE_MATCH");
      } else if (diff !== null && diff > 14) {
        score -= 5;
      }
    }

    if (row.leave_date && ep.leave_date) {
      const diff = absDaysDiff(row.leave_date, ep.leave_date);
      if (diff !== null && diff <= WORKDAY_JOIN_LEAVE_TOLERANCE_DAYS) {
        score += 5;
        signals.push("LEAVE_DATE_MATCH");
      }
    } else if (row.leave_date === null && ep.leave_date === null) {
      score += 3;
      signals.push("LEAVE_DATE_MATCH");
    }

    if (attendanceDates.length > 0) {
      score += 10;
      signals.push("ATTENDANCE_MATCH");
    }

    const boundedScore = Math.max(0, Math.min(100, score));
    const safeCccd = sanitizeMaskedCccd(candidate.masked_cccd);
    const safeBorrowedCccd = isBorrowedEpisode
      ? sanitizeMaskedCccd(ep.borrowed_holder_cccd_masked)
      : null;
    const summaryParts = [
      candidate.worker_code,
      candidate.full_name,
      ep.join_date ? `Vào ${ep.join_date}` : null,
      viaLoan ? "TEMPORARY_LOAN" : null,
      isBorrowedEpisode && borrowedHolderName
        ? `Mượn CCCD: ${borrowedHolderName}${safeBorrowedCccd ? ` (${safeBorrowedCccd})` : ""}`
        : null,
      safeCccd,
    ].filter(Boolean);

    const candidateResult: ScoredCandidate = {
      worker_id: candidate.worker_id,
      worker_code: candidate.worker_code,
      score: boundedScore,
      signals,
      masked_summary: summaryParts.join(" · "),
      ...(isBorrowedEpisode
        ? {
            is_borrowed_id: true,
            borrowed_holder_full_name: borrowedHolderName || null,
            borrowed_holder_cccd_masked: safeBorrowedCccd,
          }
        : {}),
      has_cccd_name_mismatch: hasCccdNameMismatch,
      matched_via_temporary_loan: viaLoan,
      matched_via_borrowed_id: useBorrowedMatch,
    };

    if (
      !best ||
      candidateResult.score > best.score ||
      (candidateResult.score === best.score &&
        best.has_cccd_name_mismatch &&
        !candidateResult.has_cccd_name_mismatch)
    ) {
      best = candidateResult;
    }
  }

  return best;
}

/**
 * Deterministic Tier-1 matcher across BI workers assigned to each row's `project_id`
 * (including `TEMPORARY_LOAN` home & borrowed episodes). Runs in `< 1s` with 0 AI cost.
 */
export function matchPayrollRowsTier1(
  rows: readonly ParsedPayrollRow[],
  candidates: readonly Tier1WorkerCandidate[],
): Tier1RowMatchResult[] {
  const projectIndex = new Map<
    string,
    Array<{ candidate: Tier1WorkerCandidate; normName: string }>
  >();

  for (const candidate of candidates) {
    const normName = normalizePayrollAliasKey(candidate.full_name);
    const seenProjects = new Set<string>();
    for (const ep of candidate.episodes) {
      for (const pid of [ep.project_id, ep.loan_to_project_id, ep.home_project_id]) {
        if (!pid || seenProjects.has(pid)) continue;
        seenProjects.add(pid);
        const list = projectIndex.get(pid) ?? [];
        list.push({ candidate, normName });
        projectIndex.set(pid, list);
      }
    }
  }

  return rows.map((row) => {
    if (!row.project_id) {
      return {
        row_index: row.row_index,
        resolved_worker_id: null,
        match_tier: "UNMATCHED",
        match_score: 0,
        candidates: [],
        has_cccd_name_mismatch: false,
        matched_via_temporary_loan: false,
        matched_via_borrowed_id: false,
      };
    }

    const pool = projectIndex.get(row.project_id) ?? [];
    const scored: ScoredCandidate[] = [];
    for (const entry of pool) {
      const res = scoreCandidateForRow(row, entry.candidate, entry.normName);
      if (res) scored.push(res);
    }

    scored.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return a.worker_code.localeCompare(b.worker_code);
    });

    const top = scored.slice(0, WORKDAY_TIER1_MAX_CANDIDATES);
    const top1 = top[0];
    const top2 = top[1];

    let matchTier: WorkdayMatchTier = "UNMATCHED";
    let resolvedWorkerId: string | null = null;

    if (top1) {
      const hasClearMargin = !top2 || top1.score - top2.score >= WORKDAY_TIER1_MARGIN_THRESHOLD;
      if (
        !top1.has_cccd_name_mismatch &&
        top1.score >= WORKDAY_TIER1_AUTO_THRESHOLD &&
        hasClearMargin
      ) {
        matchTier = "AUTO_DETERMINISTIC";
        resolvedWorkerId = top1.worker_id;
      } else if (top1.score >= 40 || top1.has_cccd_name_mismatch) {
        matchTier = "AMBIGUOUS";
      }
    }

    return {
      row_index: row.row_index,
      resolved_worker_id: resolvedWorkerId,
      match_tier: matchTier,
      match_score: top1?.score ?? 0,
      candidates: top.map((c) => ({
        worker_id: c.worker_id,
        worker_code: c.worker_code,
        score: c.score,
        signals: c.signals,
        masked_summary: c.masked_summary,
        ...(c.is_borrowed_id
          ? {
              is_borrowed_id: true,
              borrowed_holder_full_name: c.borrowed_holder_full_name ?? null,
              borrowed_holder_cccd_masked: c.borrowed_holder_cccd_masked ?? null,
            }
          : {}),
      })),
      has_cccd_name_mismatch: Boolean(top1?.has_cccd_name_mismatch),
      matched_via_temporary_loan: Boolean(
        matchTier === "AUTO_DETERMINISTIC" && top1?.matched_via_temporary_loan,
      ),
      matched_via_borrowed_id: Boolean(
        matchTier === "AUTO_DETERMINISTIC" && top1?.matched_via_borrowed_id,
      ),
    };
  });
}
