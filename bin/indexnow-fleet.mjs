#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { auditSite, checkPrivateFirewall } from "../src/audit.mjs";
import { parseGscSnapshots, summarizeGscTelemetry } from "../src/ranks.mjs";

const args = process.argv.slice(2);
if (args.includes("-h") || args.includes("--help") || !args.includes("--config")) {
  console.log(`indexnow-fleet 1.0.0 - Multi-domain SEO, llms.txt, sitemap, and IndexNow fleet runner

Usage:
  indexnow-fleet --config fleet.json [--live] [--endpoint https://api.indexnow.org/IndexNow]
`);
  process.exit(args.includes("-h") || args.includes("--help") ? 0 : 2);
}

const cfgIdx = args.indexOf("--config");
const cfgPath = resolve(args[cfgIdx + 1]);
const cfg = JSON.parse(readFileSync(cfgPath, "utf8"));
const live = args.includes("--live");
const epIdx = args.indexOf("--endpoint");
const endpoint = epIdx !== -1 && epIdx + 1 < args.length ? args[epIdx + 1] : undefined;

const privateOrigins = Array.isArray(cfg.privateSites) ? cfg.privateSites : [];
const sites = Array.isArray(cfg.publicSites) ? cfg.publicSites : [];

const results = [];
for (const site of sites) {
  results.push(
    await auditSite(site, {
      live,
      endpoint,
      privateOrigins,
    }),
  );
}

const firewall = await checkPrivateFirewall(privateOrigins);
const snapDir = cfg.snapshotsDir ? resolve(dirname(cfgPath), cfg.snapshotsDir) : null;
const gscTelemetry = summarizeGscTelemetry(parseGscSnapshots(snapDir), cfg.rankGoal || 100);

const report = {
  ok: results.every((r) => r.homeStatus === 200) && firewall.allIntact,
  mode: live ? "live" : "dry-run",
  measuredAtUtc: new Date().toISOString(),
  totalPublicSitemapUrls: results.reduce((sum, r) => sum + r.sitemapUrls, 0),
  sites: results,
  privateFirewall: firewall,
  gscTelemetry,
};

console.log(JSON.stringify(report, null, 2));
process.exit(report.ok ? 0 : 1);
