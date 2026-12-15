/**
 * Honest Google Search Console & Bing Webmaster snapshot parser (zero fabricated ranks).
 */

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

export function parseCsvLine(line) {
  const out = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === "," && !inQuotes) {
      out.push(cur);
      cur = "";
    } else {
      cur += ch;
    }
  }
  out.push(cur);
  return out;
}

function parseFiniteNonNeg(val) {
  const cleaned = String(val ?? "")
    .trim()
    .replace(/,/g, "");
  if (!cleaned) return 0;
  const n = Number(cleaned);
  return Number.isFinite(n) && n >= 0 ? n : 0;
}

function parseValidPosition(val) {
  const cleaned = String(val ?? "")
    .trim()
    .replace(/,/g, "");
  if (!cleaned) return Number.NaN;
  const n = Number(cleaned);
  return Number.isFinite(n) && n > 0 ? n : Number.NaN;
}

function normalizeQuery(val) {
  return String(val ?? "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

function upsertQuery(byQuery, entry) {
  const prev = byQuery.get(entry.query);
  if (
    !prev ||
    entry.position < prev.position ||
    (entry.position === prev.position &&
      (entry.impressions > prev.impressions ||
        (entry.impressions === prev.impressions && entry.clicks > prev.clicks)))
  ) {
    byQuery.set(entry.query, entry);
  }
}

function detectCsvColumns(headerLine) {
  const headers = parseCsvLine(headerLine).map((h) => h.trim().toLowerCase());
  const findIdx = (rx) => headers.findIndex((h) => rx.test(h));
  const queryIdx = findIdx(
    /(?:^|[^a-z])(quer(y|ies)|keyword|search[\s_]+term)(?:$|[^a-z])/,
  );
  const clicksIdx = findIdx(/(?:^|[^a-z])clicks?(?:$|[^a-z])/);
  const impressionsIdx = findIdx(/(?:^|[^a-z])impressions?(?:$|[^a-z])/);
  const posIdx = findIdx(/(?:^|[^a-z])pos(ition)?(?:$|[^a-z])/);
  const hasKnownHeader =
    queryIdx >= 0 || clicksIdx >= 0 || impressionsIdx >= 0 || posIdx >= 0;
  if (hasKnownHeader) {
    return {
      queryIdx: Math.max(queryIdx, 0),
      clicksIdx,
      impressionsIdx,
      posIdx,
    };
  }
  return { queryIdx: 0, clicksIdx: 1, impressionsIdx: 2, posIdx: 4 };
}

export function parseGscSnapshots(snapshotsDir) {
  if (!snapshotsDir || !existsSync(snapshotsDir)) {
    return { files: [], skippedFiles: [], byQuery: new Map() };
  }
  const candidates = readdirSync(snapshotsDir)
    .filter((f) => f.endsWith(".json") || f.endsWith(".csv"))
    .sort();
  const files = [];
  const skippedFiles = [];
  const byQuery = new Map();

  for (const f of candidates) {
    const full = resolve(snapshotsDir, f);
    try {
      const raw = readFileSync(full, "utf8").replace(/^\uFEFF/, "");
      if (f.endsWith(".json")) {
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== "object") {
          skippedFiles.push(f);
          continue;
        }
        const rows = Array.isArray(parsed)
          ? parsed
          : parsed.rows || parsed.queries;
        if (!Array.isArray(rows)) {
          skippedFiles.push(f);
          continue;
        }
        for (const r of rows) {
          if (!r || typeof r !== "object") continue;
          const q = normalizeQuery(r.query || r.keyword || r.keys?.[0]);
          if (!q) continue;
          const pos = parseValidPosition(r.position ?? r.avg_position);
          if (!Number.isFinite(pos)) continue;
          upsertQuery(byQuery, {
            query: q,
            position: pos,
            clicks: parseFiniteNonNeg(r.clicks),
            impressions: parseFiniteNonNeg(r.impressions),
            source: f,
          });
        }
        files.push(f);
      } else {
        const lines = raw
          .split(/\r\n|\r|\n/)
          .filter((l) => l.trim().length > 0);
        if (lines.length < 2) {
          skippedFiles.push(f);
          continue;
        }
        const { queryIdx, clicksIdx, impressionsIdx, posIdx } = detectCsvColumns(lines[0]);
        if (posIdx < 0) {
          skippedFiles.push(f);
          continue;
        }
        const minCols = Math.max(queryIdx, posIdx) + 1;
        for (const line of lines.slice(1)) {
          const parts = parseCsvLine(line);
          if (parts.length < minCols) continue;
          const q = normalizeQuery(parts[queryIdx]);
          if (!q) continue;
          const pos = parseValidPosition(parts[posIdx]);
          if (!Number.isFinite(pos)) continue;
          upsertQuery(byQuery, {
            query: q,
            position: pos,
            clicks: clicksIdx >= 0 ? parseFiniteNonNeg(parts[clicksIdx]) : 0,
            impressions: impressionsIdx >= 0 ? parseFiniteNonNeg(parts[impressionsIdx]) : 0,
            source: f,
          });
        }
        files.push(f);
      }
    } catch {
      skippedFiles.push(f);
    }
  }
  return { files, skippedFiles, byQuery };
}

export function summarizeGscTelemetry(gsc, goalTop1 = 100) {
  let top1 = 0;
  let top3 = 0;
  let top10 = 0;
  let totalClicks = 0;
  let totalImpressions = 0;
  let tracked = 0;

  for (const row of gsc.byQuery.values()) {
    tracked += 1;
    totalClicks += row.clicks;
    totalImpressions += row.impressions;
    if (row.position <= 1.5) top1 += 1;
    if (row.position <= 3.5) top3 += 1;
    if (row.position <= 10.5) top10 += 1;
  }

  return {
    snapshot_files_loaded: gsc.files.length,
    snapshot_files_skipped: (gsc.skippedFiles || []).length,
    gsc_queries_tracked: tracked,
    verified_rank_1_terms: top1,
    verified_top_3_terms: top3,
    verified_top_10_terms: top10,
    goal_completion_pct: goalTop1 > 0 ? Number(((top1 / goalTop1) * 100).toFixed(2)) : 0,
    total_clicks: totalClicks,
    total_impressions: totalImpressions,
  };
}
