# indexnow-fleet

Multi-domain SEO auditing, `/llms.txt` + `sitemap.xml` validation, HTML `<title>` / meta / canonical / JSON-LD / `noindex` inspection, 301 redirect verification, private-origin firewall enforcement, IndexNow batch submission, and honest Search Console snapshot + rank-delta telemetry.

## Capabilities

- **Multi-Domain SEO Sweep (`src/sweep.mjs`)**: Verifies `301`/`308` canonical redirects, HTML title/description/canonical/OG tags, valid `application/ld+json` schemas, and zero accidental `noindex` leakage.
- **Chronological Rank Deltas (`src/ranks.mjs`)**: Parses historical CSV/JSON Search Console snapshots and calculates query-level position improvements, regressions, and top movers without fabricated metrics.
- **Sitemap, `llms.txt` & IndexNow (`src/audit.mjs`)**: Enforces strict private-domain exclusion, verifies IndexNow keys, and submits up to 10,000 URLs per batch.

## Quick Start

```bash
git clone https://github.com/shinnjr/indexnow-fleet.git
cd indexnow-fleet
npm test
node bin/indexnow-fleet.mjs --config examples/fleet.example.json
```

## License

All Rights Reserved (Source-Available, View-Only). See [LICENSE](LICENSE).
