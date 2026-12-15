/**
 * Honest Google Search Console & Bing Webmaster snapshot parser + chronological rank-delta tracker.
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
  const cleaned = String(val ?? "").trim().replace(/,/g, "");
  if (!cleaned) return 0;
  const n = Number(cleaned);
  return Number.isFinite(n) && n >= 0 ? n : 0;
}

function parseValidPosition(val) {
  const cleaned = String(val ?? "").trim().replace(/,/g, "");
  if (!cleaned) return Number.NaN;
  const n = Number(cleaned);
  return Number.isFinite(n) && n > 0 ? n : Number.NaN;
}

function normalizeQuery(val) {
  return String(val ?? "").toLowerCase().replace(/\s+/g, " ").trim();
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
  const queryIdx = findIdx(/(?:^|[^a-z])(quer(y|ies)|keyword|search[\s_]+term)(?:$|[^a-z])/);
  const clicksIdx = findIdx(/(?:^|[^a-z])clicks?(?:$|[^a-z])/);
  const impressionsIdx = findIdx(/(?:^|[^a-z])impressions?(?:$|[^a-z])/);
  const posIdx = findIdx(/(?:^|[^a-z])pos(ition)?(?:$|[^a-z])/);
  const hasKnownHeader = queryIdx >= 0 || clicksIdx >= 0 || impressionsIdx >= 0 || posIdx >= 0;
  if (hasKnownHeader) {
    return { queryIdx: Math.max(queryIdx, 0), clicksIdx, impressionsIdx, posIdx };
  }
  return { queryIdx: 0, clicksIdx: 1, impressionsIdx: 2, posIdx: 4 };
}

function parseSingleSnapshotFile(full, filename) {
  const raw = readFileSync(full, "utf8").replace(/^\uFEFF/, "");
  const map = new Map();
  if (filename.endsWith(".json")) {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return null;
    const rows = Array.isArray(parsed) ? parsed : parsed.rows || parsed.queries;
    if (!Array.isArray(rows)) return null;
    for (const r of rows) {
      if (!r || typeof r !== "object") continue;
      const q = normalizeQuery(r.query || r.keyword || r.keys?.[0]);
      if (!q) continue;
      const pos = parseValidPosition(r.position ?? r.avg_position);
      if (!Number.isFinite(pos)) continue;
      upsertQuery(map, { query: q, position: pos, clicks: parseFiniteNonNeg(r.clicks), impressions: parseFiniteNonNeg(r.impressions), source: filename });
    }
    return map;
  }
  const lines = raw.split(/\r\n|\r|\n/).filter((l) => l.trim().length > 0);
  if (lines.length < 2) return null;
  const { queryIdx, clicksIdx, impressionsIdx, posIdx } = detectCsvColumns(lines[0]);
  if (posIdx < 0) return null;
  const minCols = Math.max(queryIdx, posIdx) + 1;
  for (const line of lines.slice(1)) {
    const parts = parseCsvLine(line);
    if (parts.length < minCols) continue;
    const q = normalizeQuery(parts[queryIdx]);
    if (!q) continue;
    const pos = parseValidPosition(parts[posIdx]);
    if (!Number.isFinite(pos)) continue;
    upsertQuery(map, {
      query: q,
      position: pos,
      clicks: clicksIdx >= 0 ? parseFiniteNonNeg(parts[clicksIdx]) : 0,
      impressions: impressionsIdx >= 0 ? parseFiniteNonNeg(parts[impressionsIdx]) : 0,
      source: filename,
    });
  }
  return map;
}

export function parseGscSnapshots(snapshotsDir) {
  if (!snapshotsDir || !existsSync(snapshotsDir)) {
    return { files: [], skippedFiles: [], byQuery: new Map(), snapshots: [] };
  }
  const candidates = readdirSync(snapshotsDir).filter((f) => f.endsWith(".json") || f.endsWith(".csv")).sort();
  const files = [];
  const skippedFiles = [];
  const byQuery = new Map();
  const snapshots = [];

  for (const f of candidates) {
    const full = resolve(snapshotsDir, f);
    try {
      const parsedMap = parseSingleSnapshotFile(full, f);
      if (!parsedMap) {
        skippedFiles.push(f);
        continue;
      }
      files.push(f);
      snapshots.push({ file: f, byQuery: parsedMap });
      for (const entry of parsedMap.values()) upsertQuery(byQuery, entry);
    } catch {
      skippedFiles.push(f);
    }
  }
  return { files, skippedFiles, byQuery, snapshots };
}

export function computeRankDeltas(gsc) {
  const snaps = gsc?.snapshots || [];
  if (snaps.length < 2) {
    return { compared: false, prevFile: null, latestFile: snaps[0]?.file || null, improved: 0, declined: 0, unchanged: 0, newEntries: 0, topMovers: [] };
  }
  const prev = snaps[snaps.length - 2];
  const latest = snaps[snaps.length - 1];
  let improved = 0;
  let declined = 0;
  let unchanged = 0;
  let newEntries = 0;
  const movers = [];

  for (const [q, cur] of latest.byQuery.entries()) {
    const old = prev.byQuery.get(q);
    if (!old) {
      newEntries += 1;
      continue;
    }
    const delta = Number((old.position - cur.position).toFixed(2));
    if (delta > 0) improved += 1;
    else if (delta < 0) declined += 1;
    else unchanged += 1;
    if (delta !== 0) {
      movers.push({ query: q, prevPosition: old.position, latestPosition: cur.position, delta });
    }
  }
  movers.sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta));
  return {
    compared: true,
    prevFile: prev.file,
    latestFile: latest.file,
    improved,
    declined,
    unchanged,
    newEntries,
    topMovers: movers.slice(0, 15),
  };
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
    rank_deltas: computeRankDeltas(gsc),
  };
}
