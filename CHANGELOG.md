# Cache Flow releases

Versions follow major.minor.patch: a new major for a new part of the app, a minor for new features, a patch for fixes. The version shows on the About page and is stamped (as `build`) into every data file the collector writes.

## 2.1.1 (2026-12-09)
- Board repair, done by hand: 25 broken boards replaced with the board a current posting sits on (Airbyte, Alchemy, Browserbase, WatchGuard, Oasis Security, Parloa, Picus Security, PostHog, Quantinuum, Radiant Security, Railway, Relyance AI, RevenueCat, Ro, Saronic, Sentry, SEON, Stytch, Synthesia, Writer, Tekion, Sprinto, Transcarent, Viz.ai, SimSpace).
- 19 employers that hire through systems Cache Flow cannot read (iCIMS, Jobvite, Rippling, their own sites) now show as careers links instead of broken boards. Assetnote points to Searchlight Cyber, which acquired it.
- Lever boards hosted in the EU (jobs.eu.lever.co) are read from Lever's EU feed; Quantinuum uses it.
- 16 employers with no board found in search stay queued for the automatic repair probe.

## 2.1.0 (2026-12-09)
- Sources: 39 requested employers queued for discovery (threat intelligence and security research vendors; security operations, identity and AI-security companies). Each is added only when its board is linked from the company's own website or its postings name the company.
- Board repair: 58 registry employers whose job board stopped working are re-checked the same way; a board found replaces the broken one.
- Fixed directly from postings: Persona, ProjectDiscovery, Pindrop, Postman, Push Security.

## 2.0.1 (2026-12-09)
- Fix: page headings no longer spin while a view loads. Two animations shared the name `wipe`, so the radar's rotation was applied to every heading's reveal.

## 2.0.0 (2026-12-09)
- Trends tab: weekly market brief, industries and job categories against the market, AI involvement and pay premium, employer scorecard with clickable names, pay and skills, copyable talking points.
- Signals: 16 weeks of what employers ask for, reconstructed from posting dates with a survival correction; cohorts for all security roles and hands-on security research skills; CSV download.
- Matches: employer picker covering every board, sort by top of the pay range from the table header, search criteria moved next to the results.
- Collector: abroad check re-run on carried-forward roles; Grok Build (formerly Cursor); DataDome and VulnCheck added.

Earlier builds were tagged by date (last: 20261208j).
