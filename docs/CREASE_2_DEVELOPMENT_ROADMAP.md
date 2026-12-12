# Crease 2.0 development roadmap

Checkpoint reconciliation: **Phases 1–5 are independently approved at `e1b7bf3` on `feature/local-first`.** The Phase 5 baseline is 797 application tests, 24 isolated database tests, 11 native Chrome checks and seven existing TypeScript diagnostics. Earlier pending-review statements are historical. The [Phase 6 Mobile workflow](./PHASE_6_MOBILE.md) runs under isolated test activation; production credential issuance and migration activation remain gated.

Companion: [architecture](./CREASE_2_ARCHITECTURE.md). Evidence: [existing audit](../CREASE_CODEBASE_AUDIT.md). The roadmap preserves existing UI/domain behavior and introduces independently testable adapters. It is not authorization to deploy, install dependencies or apply migrations during this documentation task.

## 1. Baseline and production safety

| Baseline | Status |
|---|---|
| Branch | `feature/local-first`, verified by inspection |
| Base commit | `7fb43b7`, verified as current HEAD |
| Application tests | User-provided verified result: 355 passed across 59 files |
| Database tests | User-provided verified result: 24 passed |
| Total | 379 existing passing tests; preserve and extend |
| Production build / PWA worker generation | User-provided verified successes |
| Current task verification | Source/build-wrapper inspection and document validation only; no test rerun claimed |

Existing untracked audit/output/temporary artifacts must remain untouched. The original planning task added only its two documents. The subsequently authorized Phase 1 implementation is recorded in section 8; no commits, pushes, migrations, installations or lockfile changes were made.

For future implementation:

- Keep Cloud Mode as the default. Local modes require explicit feature selection and authority grants; network failure must never silently change modes.
- Preserve all 379 baseline tests; do not lower coverage by deleting or weakening assertions to accommodate regressions. Add tests for new behavior and retain legacy expectations under Cloud Mode.
- Keep production database/credentials out of local tests. Use isolated synthetic accounts/tournaments and a separately provisioned staging environment.
- Branch in small reviewable increments from `feature/local-first`. Preserve Lovable-connected published history; no force pushes or rewriting published commits. Release code rollback uses ordinary revert commits, not history rewriting.
- No production schema changes before a reviewed compatibility plan, backup, migration/restore rehearsal and explicit rollout authorization.
- Cloud build and PWA output must remain valid after each merged increment. Desktop artifacts must not overwrite cloud outputs.
- Runtime interfaces, protocol versions and schema versions must be versioned. A feature flag is not a safe data rollback after local writes have begun.

Current validation commands are declared in [package.json](../package.json): `npm.cmd test`, `npm.cmd run test:fixtures:db`, and `npm.cmd run build` on Windows. Run them in implementation phases as appropriate without installing/upgrading dependencies incidentally. The build must also verify app-shell worker generation and correct deployment target. No commands are executed as part of this roadmap.

## 2. Phase structure

Each numbered phase should be split into pull-request-sized increments. “Rollback” below means a tested operational/code path, not discarding acknowledged scoring data. Complexity is relative scope, not a time promise.

### Phase 0 — Reproducible baseline and contracts inventory

**Scope:** capture baseline test/build artifacts, exact resolved tool versions, effective cloud deployment target and representative synthetic cricket scenarios. No behavior changes.

**Existing modules:** [package.json](../package.json), [vite.config.ts](../vite.config.ts), [vitest.config.ts](../vitest.config.ts), [database test harness](../scripts/fixture-generator-db.test.mjs), [engine tests](../src/lib/cricket/engine.test.ts), [Super Over tests](../src/lib/cricket/super-over.test.ts), [PWA tests](../src/lib/pwa.test.ts).

**Dependencies/risk:** none beyond the baseline; user-supplied production success does not reveal the deployed Nitro preset. Complexity: small.

**Acceptance/tests:** preserve 355+24 tests, successful cloud build/worker; record command, commit, platform and artifacts. Confirm no secret values in logs. Record fixtures for boundaries/extras/wickets, innings changes, maximum wickets, undo/corrections, Super Overs, IPL progression and honors.

**Rollback:** no runtime change; remove only newly added baseline harness artifacts if needed, without touching user files.

### Phase 1 — Minimal scoring transport seam (recommended first implementation)

**Status:** completed; see section 8 for historical implementation results. Phase 2A and Phase 2B are committed; subsequent Phase 2 work is recorded below.

**Scope:** define a narrow injectable scoring transport for `readSnapshot` and `applyOperation`, with the current Supabase calls as the sole production implementation. Keep current operation/snapshot types, RPC arguments, queue order, permissions and errors unchanged. Do not introduce modes or move persistence yet.

**Existing modules:** [use-scoring.ts](../src/lib/cricket/use-scoring.ts#L36), [offline.ts](../src/lib/cricket/offline.ts), [Supabase client](../src/integrations/supabase/client.ts), [feature/offline scoring tests](../src/test/feature-offline-scoring.test.tsx), [offline tests](../src/lib/cricket/offline.test.ts).

**Dependencies/risk:** Phase 0; subtle changes to `SCORE_CONFLICT`, lost-response retries or receipt handling. Complexity: small. Proposed adapter/test modules do not yet exist.

**Acceptance/tests:** assert exact existing RPC names/payloads, expected revisions, stable operation IDs, duplicate response handling, conflict stop and pending retention on network error. Existing hook behavior and UI remain identical. No schema, package, auth, PWA or deployment edits.

**Rollback:** restore direct calls or retain the default adapter; no persisted format change. Run focused queue/permission tests, all application/database tests and cloud build before merging.

### Phase 2 — Shared pure domain and full repository contracts

**Scope:** extract dependency-free match/domain types and derivation from mixed modules. Define application-service ports for tournament management, atomic commits, assets, authority, capabilities, feed and outbox. Retain the existing cloud adapter as default. Move code incrementally, without rewriting rules.

**Existing modules:** [engine](../src/lib/cricket/engine.ts), [match derivation/live transport](../src/lib/cricket/match.ts), [scoring page](../src/routes/_authenticated/score.$matchId.tsx), [standings](../src/lib/cricket/tournament.ts), [summary](../src/lib/cricket/tournament-summary.ts), [award](../src/lib/cricket/match-award.ts), [fixtures](../src/lib/cricket/fixture-generator.ts), [playoffs](../src/lib/cricket/playoffs.ts), [settings inheritance](../src/lib/presentation-settings.ts).

**Dependencies/risk:** Phase 1; circular imports and accidentally changing statistical eligibility/tie ordering. Complexity: medium, several small increments.

**Acceptance/tests:** pure modules import no React/Supabase/Electron/browser globals; browser and Node execute identical scenario outputs. Differential tests cover engine, NRR/all-out handling, player identity, award publication revisions, Super Overs and playoff format. UI snapshots/interaction behavior remain unchanged.

**Rollback:** old cloud entry points remain re-export-compatible until migration complete. No data-format migration in this phase.

### Phase 3 — Versioned command/event and authority contract

**Scope:** specify and test canonical hashing, operation receipts, expected revisions, tournament sequence, epoch checks, undo/correction history and atomic repository conformance. Build in-memory/fake adapters for tests only before persistent adoption.

**Existing modules:** [offline replay](../src/lib/cricket/offline.ts), [scoring sync](../src/lib/cricket/use-scoring.ts), [SQL scoring invariants](../drizzle/migrations/0002_scoring_sync_audit.sql), [latest Super Over RPC](../drizzle/migrations/0023_playoff_super_over.sql), [database tests](../scripts/fixture-generator-db.test.mjs).

**Dependencies/risk:** Phase 2; single-authority and controlled-transfer design approval. Complexity: medium.

**Acceptance/tests:** same ID/same hash returns original receipt; changed hash rejected; stale revision and wrong epoch rejected; event ordering independent of timestamp; duplicate/late/gapped events deterministic; rollback leaves neither state nor outbox partially committed. No simultaneous canonical writes in modeled cooperative transfers.

**Rollback:** contracts remain unused by production cloud until later opt-in. Do not change existing operation wire format in place.

### Phase 4 — Offline authorization and licence verifier

**Status:** completed at `d52aeb8`, including the reviewed baseline's receipt corrections. Production or staging activation issuance is not included; the [authorization foundations](./PHASE_4_AUTHORIZATION.md) still define the remaining activation and device-security gates.

**Scope:** implement pure signed-credential verification and local authorization state machine using test keys, then staging-only activation issuance after review. Supabase remains identity provider. Distinguish licence, capability, authority and publisher credentials.

**Existing modules:** [Google auth](../src/lib/google-auth.ts), [auth route](../src/routes/auth.tsx), [protected route](../src/routes/_authenticated/route.tsx), [account gate](../src/components/account-access-gate.tsx), [feature access](../src/lib/feature-access.ts), [platform roles](../src/lib/platform-admin.ts), [auth tests](../src/test/auth-routing.test.ts), [account gate tests](../src/test/account-access-gate.test.tsx).

**Dependencies/risk:** Phase 3 and signed-off expiry/revocation/continuation policy; no fake roles in production. Complexity: high security review, delivered in verifier/issuer/activation increments.

**Acceptance/tests:** invalid signature/algorithm/audience/subject/key/scope/epoch/known revocation denied; finite expiry/continuation boundaries explicit; cloud outage does not invalidate valid local grant; paid cloud expiry leaves covered local rights intact; missing credentials cannot become authorized by offline status. Preserve Google login and cloud gate behavior.

**Rollback:** keep local activation disabled; cloud flow unchanged. Never deploy an unfinished verifier as a permissive fallback.

### Phase 5 — IndexedDB transactional repository

**Status:** independently approved at `e1b7bf3`; not activated in production. See [schema, transaction guarantees, validation and explicitly gated operations](./PHASE_5_INDEXEDDB.md). Production scorer and Supabase compatibility are unchanged. The recovery export is a versioned trusted snapshot; encrypted portable backup and restore remain open.

**Scope:** add Mobile storage adapter with raw entities, receipts, revisions, authority, audit/outbox and versioned migrations. Do not yet switch the production scorer. Implement recovery/export and a no-network local commit path.

**Existing modules:** [offline.ts](../src/lib/cricket/offline.ts), [use-scoring.ts](../src/lib/cricket/use-scoring.ts), [audio IndexedDB precedent](../src/lib/cricket/match-audio.ts), [dashboard saved matches](../src/routes/_authenticated/dashboard.tsx), [offline tests](../src/lib/cricket/offline.test.ts).

**Dependencies/risk:** Phases 2–4; quota, browser transaction lifetime, multi-tab writers, schema upgrades. Complexity: medium-high.

**Acceptance/tests:** abort injection at every transaction boundary gives all-or-nothing raw state/receipt/outbox; restart/refresh retains accepted operations; multiple tabs cannot overwrite queues; quota failure does not falsely acknowledge. Test real browsers as jsdom alone cannot establish persistence behavior.

**Migration safety:** existing localStorage queues remain intact. Import only after verifying source owner/match and reconciling acknowledged operation IDs; pending cloud commands are not automatically a new mobile authority. Use an import marker/checksum and backup, never two writers. Do not delete the old queue until validated recovery is possible.

**Rollback:** return to Cloud Mode only for a tournament with no new mobile-authoritative writes, or perform explicit export/reconciliation/authority transfer. Retain new store for recovery.

### Phase 6 — Complete phone-only workflow

**Status:** remediated after the independent NOT APPROVED review, for isolated signed activation; see [coverage, validation and remaining release gates](./PHASE_6_MOBILE.md). Stop for targeted independent re-review. No production activation or Phase 7 work.

**Scope:** opt-in Mobile Mode uses IndexedDB for tournament creation, teams/groups, fixture generation, settings, scoring/undo, playoffs, standings/statistics and awards. No laptop or TV required. Display local-save and pending-cloud status.

**Existing modules:** [tournament form](../src/components/cricket/tournament-form.tsx), [tournament page](../src/components/cricket/tournament-page.tsx), [tournament actions](../src/components/cricket/tournament-actions.tsx), [quick match creation](../src/routes/_authenticated/matches.new.tsx), [fixture UI](../src/components/cricket/smart-fixture-generator.tsx), [playoff hook](../src/lib/cricket/use-playoffs.ts), [honors control](../src/components/cricket/honours-control.tsx), [match award UI](../src/components/cricket/match-award.tsx), [PWA registration](../src/lib/pwa.ts).

**Dependencies/risk:** Phase 5 and activation; hidden Supabase reads in nested components, remote font/media requests, unsafe service-worker updates. Complexity: high but split by feature.

**Acceptance/tests:** a previously activated phone completes a new tournament with all network calls blocked, including restart, undo, Super Overs and awards. Local mode issues no required cloud request. Cached media/settings sufficient; unsupported storage produces clear recovery. Existing Cloud Mode tests remain green. Update activation deferred during an active local tournament.

**Rollback:** disable new Mobile tournaments; preserve/export existing local tournaments and finish them with a compatible build. No silent switch to cloud state.

### Phase 7 — Isolated desktop build and process prototype

**Scope:** in a separate build target, prove existing UI can run from local assets under Electron/Node, without relying on a Cloudflare worker artifact. Establish minimal main/preload/service boundaries and system-browser OAuth spike. No production desktop distribution yet.

**Existing modules:** [vite.config.ts](../vite.config.ts), [server.ts](../src/server.ts), [start.ts](../src/start.ts), [router](../src/router.tsx), [root route](../src/routes/__root.tsx), [PWA registration](../src/lib/pwa.ts), [Google auth](../src/lib/google-auth.ts).

**Dependencies/risk:** Phase 2 can support this in parallel with Mobile work after contract stability; new dependency approval and build-target evidence needed. Complexity: medium-high.

**Acceptance/tests:** separate outputs, existing cloud build/worker unaffected, no Node/Electron/server secret imports in web bundle, desktop assets load offline, sandbox/IPC boundaries verified, OAuth callback/state handling validated against staging. Inspect wrapper 2.27.1 behavior documented in the [architecture](./CREASE_2_ARCHITECTURE.md#5-nitro-cloudflare-and-packaging-separation), not just its config comment.

**Rollback:** exclude desktop targets from normal build; remove only prototype artifacts. Do not alter deployed Nitro preset to make desktop work.

### Phase 8 — Managed local PostgreSQL and desktop repository

**Scope:** supervisor-managed database/API, minimal local roles and transactional repository adapter. Reuse shared domain services; preserve constraint/security semantics without treating Supabase Auth's schema as a locally writable identity directory.

**Existing modules:** [SQL migrations](../drizzle/migrations), particularly [scoring](../drizzle/migrations/0002_scoring_sync_audit.sql), [fixture persistence](../drizzle/migrations/0010_smart_fixture_generator.sql), [tournament guards](../drizzle/migrations/0016_platform_tournament_management.sql), [global guard](../drizzle/migrations/0018_global_application_settings.sql), [independent matches](../drizzle/migrations/0019_independent_match_management.sql), [Super Over validation](../drizzle/migrations/0023_playoff_super_over.sql), [PGlite tests](../scripts/fixture-generator-db.test.mjs).

**Dependencies/risk:** Phases 3–4 and 7; SQL auth adaptation, broad locking, process permissions, installer compatibility. Complexity: high, separate database provisioning/API/transaction slices.

**Acceptance/tests:** no manual DB setup; app starts/stops/restarts service; port conflicts handled; role cannot bypass scopes; atomicity/idempotency suite passes on real PostgreSQL as well as shared adapter tests. Parallel tournaments do not acquire a platform-wide lock per ball. Prove quota/maintenance invariants after any lock redesign.

**Rollback:** versioned pre-migration backup; old local schema preserved until validated upgrade. Legacy cloud migrations are not repurposed destructively or applied to production by installer.

### Phase 9 — Desktop scoring, HDMI and optional LAN

**Scope:** first direct laptop scoring plus second-display read-only fullscreen; then optional LAN phone enrollment/API/WSS and hotspot/router support. Keep these as separate acceptance increments.

**Existing modules:** [score page](../src/routes/_authenticated/score.$matchId.tsx), [TV route](../src/routes/display.$matchId.tsx), [TV feed](../src/lib/cricket/tv-feed.ts), [TV presentation](../src/components/cricket/tv-presentation.tsx), [TV highlights](../src/components/cricket/tv-highlight.tsx), [TV honors](../src/components/cricket/tv-honours.tsx), [audio](../src/components/cricket/match-audio.tsx), [presentation state](../src/lib/cricket/tournament-presentation.ts).

**Dependencies/risk:** Phase 8 and local assets; display/hotspot/TLS platform differences, event replay on reconnect. Complexity: medium per increment.

**Acceptance/tests:** HDMI operation with all internet disabled and no router; secondary screen has no controls; unplug/replug does not interrupt scoring. Actual phone scores through authenticated LAN while authority remains desktop. Wi-Fi loss buffers proposals without calling them committed. Reconnect avoids duplicated celebrations; winning/hat-trick priority and settings restrictions preserved.

**Rollback:** disable optional LAN or second-window launch independently; laptop scoring remains available. Never downgrade a local tournament to unsynchronized cloud state.

### Phase 10 — Cloud ingestion and publisher

**Scope:** Move the cloud runtime to independently controlled Supabase infrastructure, replacing the Lovable runtime dependency. Stage an authority-enforcing receiver with durable receipts. Both Mobile and Desktop & TV publish asynchronously using bounded retries, cursors, incremental changes and batches where appropriate. No cloud response is required for authoritative local scoring. Complete cooperative transfer and opt-in authority fencing.

**Existing modules:** [scoring operation contract](../src/lib/cricket/offline.ts), [sync hook](../src/lib/cricket/use-scoring.ts), [Supabase integration](../src/integrations/supabase), [platform permission helpers](../drizzle/migrations/0015_platform_user_management.sql), [tournament management](../drizzle/migrations/0016_platform_tournament_management.sql), [independent match management](../drizzle/migrations/0019_independent_match_management.sql).

**Dependencies/risk:** Phases 3–6 or 8–9, policy approval; migration compatibility and legacy mutation bypass. Complexity: high, receiver/publisher/transfer separate increments.

**Acceptance/tests:** duplicates/lost ACK/out-of-order/gaps/hash mismatch/old epoch rejected or resolved correctly; server revalidates shared domain rules. Complete outbox replay after long outage converges exactly. Worker shutdown/database failure does not delay local commits. Cross-owner IDs/keys fail. Legacy cloud writes denied only for opted-in local-authority tournaments after transfer.

**Rollback:** stop publishing, keep local operation/outbox safe. Receiver supports previous protocol for a defined window. Reverting hosting mode requires frozen source, validated checkpoint and explicit authority transfer.

### Phase 11 — Public projections and Redis cache

**Scope:** Use free-tier infrastructure as the primary target. Publish incremental and batched updates where appropriate. Build compact public score projections with durable jobs, revision-protected shared Redis caching, visibility tombstones and bounded warmup. Use configurable request, database-concurrency and bandwidth budgets; coalesce misses and prohibit uncontrolled database fallback during cache or cloud failure. Add a read adapter without switching all legacy spectators.

**Existing modules:** [live reader](../src/lib/cricket/match.ts), [spectator route](../src/routes/match.$matchId.tsx), [spectator stats](../src/components/cricket/spectator-live-stats.tsx), [tournament reader](../src/lib/cricket/use-tournament.ts), [tournament summary](../src/lib/cricket/tournament-summary.ts), [format-aware honors](../src/lib/cricket/honours-matches.ts), [public snapshot SQL](../drizzle/migrations/0022_public_live_match_snapshot.sql).

**Dependencies/risk:** Phase 10; cache race/eviction, visibility leakage, SQL fallback storm. Complexity: medium-high.

**Acceptance/tests:** stale revision never overwrites newer projection, including after Redis eviction; same-version hash mismatch alerts; hiding prevents stale resurrection; Redis outage cannot invoke per-viewer full-history queries. Bounded rebuild from PostgreSQL works after total cache loss. Projection parity with engine/standings/awards across undo and Super Overs.

**Rollback:** opt-in reader flag can return to an authorized bounded PostgreSQL projection service, not uncontrolled full-history polling. Stop cache worker without affecting local stores or accepted cloud events.

### Phase 12 — Spectator admission and delivery

**Scope:** Spectators retrieve published cloud/cache data, never directly from a scorer's device. Use visibility-safe CDN edge caching, adaptive conditional polling, request coalescing, atomic per-tournament admission and rate limiting. Gracefully serve eligible last-known scores with visible source synchronization timestamps or bounded unavailability. Measure admitted spectator capacity against current provider request, connection and bandwidth quotas on the chosen free tiers; configure budgets and publish measured limits, not unlimited-capacity guarantees. Gate v2 endpoints; keep legacy behavior until deliberate migration.

**Existing modules:** [public home](../src/routes/index.tsx), [public tournament listing](../src/components/cricket/public-tournaments.tsx), [public tournament route](../src/routes/t.$tournamentId.tsx), [match route](../src/routes/match.$matchId.tsx), [live reader](../src/lib/cricket/match.ts), [visibility fixes](../drizzle/migrations/0020_tournament_owner_returning_rls.sql), [match visibility](../drizzle/migrations/0021_match_visibility_returning_rls.sql).

**Dependencies/risk:** Phase 11; CDN bypass, raw API bypass, Redis failover forgetting leases and regional latency. Complexity: medium-high.

**Acceptance/tests:** 150 admitted sessions/tournament and 750 total across five installations; overload attempts rejected/delayed predictably; Redis restart cannot admit new sessions alongside untracked old leases; no session-ID swapping across tournaments. Stale score/source time displayed correctly. Verify access from multiple geographic test regions and no install requirement.

**Rollback:** pause new spectator admission or serve an authorized delayed projection. Local scoring continues. Do not reopen raw public table access as an emergency capacity workaround.

### Phase 13 — Backups, signed distribution and release rehearsal

**Scope:** verified automatic desktop backups, mobile export/recovery, signed Windows installer/update manifests, rollback-compatible migrations, update deferral, operator runbooks and staging commercial activation.

**Existing modules:** [PWA policy](../src/lib/pwa.ts), [offline recovery](../src/lib/cricket/use-scoring.ts#L112), [audio assets](../src/lib/cricket/match-audio.ts), [settings](../src/routes/settings.tsx), [build configuration](../vite.config.ts). Installer/backup/licence services are new proposed components, not existing modules.

**Dependencies/risk:** local workflows and sync stable; signing keys, backup key recovery, package redistribution and interrupted upgrades. Complexity: high validation effort.

**Acceptance/tests:** clean Windows installation without developer tools/manual DB setup; offline startup; clean-host backup restoration; signature rejection/tamper/downgrade tests; active tournament blocks update activation; paid cloud expiry does not disable lifetime-covered local functionality. Do not certify capacity before Phase 14.

**Rollback:** retain previous signed compatible release and pre-upgrade backups; block binary downgrade incompatible with current schema. Preserve outbox/authority on reinstall; never default to deleting user data.

### Phase 14 — Reliability qualification and controlled rollout

**Scope:** execute the matrix below on representative hardware, correct failures in focused patches, pilot noncritical tournaments, then authorize a release. Document actual capacity and supported browser/Windows versions.

**Existing modules:** entire [application test suite](../src), [database test harness](../scripts/fixture-generator-db.test.mjs), [PWA tests](../src/lib/pwa.test.ts), plus new adapter/protocol/browser/process/load tests introduced in earlier phases.

**Dependencies/risk:** all applicable gates; synthetic tests alone cannot cover installer/network/operator failures. Complexity: sustained validation.

**Acceptance:** all final readiness criteria pass with reproducible artifacts. **Rollback:** stop new activations/cutovers; let existing local tournaments finish on a supported compatible version, collect diagnostics and reconcile explicitly. Production cloud release remains supported throughout.

## 3. Required automated and operational test plan

### Topology and measurements

Use at least five unique installations and five isolated tournaments: for example three Mobile authorities and two Desktop authorities, distinct subjects/keys and deliberately overlapping human-readable team/player names. Add multiple simultaneous matches within a Desktop tournament. Test both different owners and two tournaments under one owner. Scoring authority is never duplicated just to generate load.

Admit 150 spectator sessions to each tournament, 750 aggregate. Attempt 500 per tournament for overload (2,500 attempts total); the admitted cap remains configured at 150. Numbers are **test targets**, not certified supported production traffic. Run an eight-hour soak, at least 30 sequential match completions, bursts and concurrent match scoring.

Measure local p50/p95/p99 commit latency, TV update latency, browser storage, database locks/connections/CPU/IO, memory growth, outbox size/age, cloud convergence time, Redis hit/miss/eviction, gateway request counts, admission counts, public freshness and error rates. Use operation/epoch/revision correlation, not secret-bearing payload logs. Suggested p95 targets are in the [architecture](./CREASE_2_ARCHITECTURE.md#16-reliability-targets); approve hardware and thresholds before declaring a pass.

| Scenario | Injection / action | Required assertions |
|---|---|---|
| Five-installation isolation | Swap tenant/tournament/match IDs, capabilities, cache keys and session tokens | API/DB denies cross-scope access; no cache/standings contamination |
| 150 each / 750 aggregate | Sustained live scoring and viewer churn | Measured budget met; cache-based work bounded; local scoring unaffected |
| Overload | 500 attempts per tournament, burst refresh and reconnect | Atomic cap, bounded retries/waiting, fairness across tournaments; no database fallback flood |
| Cloud database failure | Drop/time out ingestion and projection DB calls while internet works | Local commits/undo continue; bounded publisher retry; pending state accurate |
| Redis failure | Stop/cache-flush/restart Redis during admitted traffic | New admission fails closed; generation change safe; bounded stale/unavailable responses; no stampede |
| Internet loss | Disconnect WAN while preserving LAN | Phone-only and desktop/HDMI usable; queues persist; cloud UI shows old source timestamp |
| Browser restart | Close/reopen Mobile after committed and in-flight transactions | Committed records survive within browser guarantees; aborted command not falsely acknowledged; dedup retry |
| Laptop restart | Kill API/DB/publisher at transaction/ACK boundaries and reboot | Automatic startup, committed records intact, receipt/outbox consistent, no manual DB intervention |
| Sync recovery | Duplicate, delay, reorder/drop batches and ACKs | Exact raw-log convergence, contiguous cursors, stable IDs, no replayed historical celebrations |
| Offline undo/correction | Edit/undo while cloud down then replay | Before/after history retained; public totals/awards corrected and stale publication invalidated |
| Authority transfer | Cooperative freeze/export/epoch switch; retry each step | Exactly one active supported authority; old-epoch cloud writes rejected; no missing cutoff events |
| Lost-host recovery | Attempt takeover without surrender | Initial unsupported path blocked; no false claim of safe automatic transfer |
| Multi-tab/mobile storage | Concurrent tabs, quota denial, schema version conflict | Transactional checks prevent lost queue writes; clear error and no fake save |
| Capability/licence | Bad signature, expired delegation, allowed continuation, cloud subscription expiry | Correct distinction among local right, permission, authority and publishing; no blanket bypass |
| Clock manipulation | Move clock forward/back and restart | Ordering unchanged; time anomalies surfaced; no trusting timestamps for authority or revocation bypass |
| Desktop LAN/HDMI | Router/hotspot loss, screen removal, DPI change | Laptop scoring/HDMI independent of WAN; phone proposals reconciled; read-only TV preserved |
| Backup/restore | Restore encrypted export/PG backup on clean device | Checksums/domain parity/assets/outbox verified; authority reconciled before writes |
| Updates | Offer/tamper/interrupt installer and PWA activation during play | Active tournament not reloaded/migrated; bad signature rejected; safe compatible recovery |
| Legacy cloud regression | Run baseline flows with local flags off | All 379 tests preserved, Google/admin/RLS/offline/TV behavior unchanged |

Required test layers: pure domain/property tests; adapter conformance; IndexedDB real-browser transaction/restart tests; real PostgreSQL concurrent transaction tests; protocol fault-injection tests; Electron process/IPC and installer tests; staged gateway/load tests; actual device/LAN/HDMI and clean-host restore drills. Existing PGlite tests omit realtime publications and do not replace tests against the actual deployed services.

## 4. Feature preservation checklist

| Behavior | Existing reference tests / modules |
|---|---|
| Runs, extras, strike, max wickets, innings, Super Overs, undo | [engine tests](../src/lib/cricket/engine.test.ts), [offline tests](../src/lib/cricket/offline.test.ts), [Super Over tests](../src/lib/cricket/super-over.test.ts) |
| Tournament/team management and fixtures | [tournament page tests](../src/components/cricket/tournament-page.test.tsx), [team editor tests](../src/components/cricket/team-editor.test.tsx), [fixture tests](../src/lib/cricket/fixture-generator.test.ts) |
| IPL/knockout progression | [playoff tests](../src/lib/cricket/playoffs.test.ts), [playoff hook tests](../src/lib/cricket/use-playoffs.test.ts) |
| NRR/points/statistics/awards | [tournament tests](../src/lib/cricket/tournament.test.ts), [summary tests](../src/lib/cricket/tournament-summary.test.ts), [award tests](../src/lib/cricket/match-award.test.ts) |
| Honors format, animations, sound, TV following | [honors tests](../src/components/cricket/tv-honours.test.tsx), [highlight tests](../src/lib/cricket/tv-highlights.test.ts), [audio tests](../src/components/cricket/match-audio.test.tsx), [feed tests](../src/lib/cricket/tv-feed.test.ts) |
| Permissions/settings/auth | [feature tests](../src/test/feature-access.test.tsx), [global defaults](../src/test/global-defaults.test.ts), [account gate tests](../src/test/account-access-gate.test.tsx), [auth routing tests](../src/test/auth-routing.test.ts) |

All inherited settings must resolve identically across adapters: application defaults, tournament override, match override and authorized feature availability. Test golden scenarios across Mobile, Desktop and Cloud; do not maintain separate award/NRR/scoring formulas to make adapters pass.

## 5. Rollback and data protection rules

- Before local data exists, flags can return users to the old cloud adapter. After local commits, rollback is a data/authority procedure, not merely a UI flag.
- Never run both old localStorage replay and new IndexedDB writer against the same tournament authority. Import with receipts, verification and a durable one-time marker.
- Back up before local schema migration; restore to an isolated store and verify before activation. Preserve operation receipts long enough to cover supported backups and delayed retries.
- Old-epoch data is quarantined, never silently discarded or merged by timestamp. An operator resolves conflicts using raw operation history.
- Cloud changes must be additive and scoped to opted-in tournaments until all compatible readers/writers are deployed. Preserve old protocol handling for a documented transition period.
- Spectator rollback can reduce freshness/availability without affecting local play. Do not weaken visibility or reopen unbounded raw reads to disguise an outage.
- Licence-server failures cannot trigger account deletion, local data deletion or an unexpected stop to already valid event authorization.

## 6. Final readiness criteria

Release only after:

1. All 379 original tests remain passing, new contract/security/adapter tests pass, cloud build and worker generation remain successful, and exact artifacts/versions are recorded.
2. Previously activated phone completes a tournament without laptop/internet; Desktop installer runs scoring/HDMI offline without developer tools/manual database setup.
3. Every accepted local commit has an atomic receipt/outbox; undo/corrections and delayed duplicates converge exactly. No unexplained data loss or stale-epoch acceptance.
4. Five-installation isolation, 750 admitted-viewer target, overload, cloud/Redis/WAN failure and eight-hour/30-match scenarios have measured results with an explicit supported capacity statement.
5. Existing Google login, platform roles, tournament scorer permissions and RLS remain effective. Offline authorization/expiry/revocation/transfer trade-offs have approved product policy.
6. A clean-host restore is demonstrated, authority reconciliation is verified and operators have a tested recovery runbook with declared RPO/RTO.
7. Desktop signing/update chain, mobile update deferral and compatible rollback are verified; no update can surprise an active tournament.
8. No private credentials appear in browser/renderer packages, logs, public DTOs or ordinary exports. Security review covers IPC, LAN API, activation, cloud ingestion, cache visibility and admission bypass.
9. A staged pilot finishes successfully before general commercial distribution. Remaining limitations are documented plainly.

## 7. Smallest safe next task

The originally recommended first task, **Phase 1 only**, is now implemented: a narrow scoring transport interface plus a Supabase adapter around the existing `scoring_snapshot` and `apply_score_operation` calls in [use-scoring.ts](../src/lib/cricket/use-scoring.ts), with behavior-preserving contract tests. LocalStorage, UI, auth, RPC payloads, database and build configuration remain unchanged.

This created the first replaceable boundary for Mobile/Desktop without requiring a new runtime, dependency or migration. The original review gate has been completed; see sections 9–11 for subsequent authorized work. IndexedDB, Electron, PostgreSQL and Redis implementation has not begun.

## 8. Phase 1 implementation record

### Files and interface

Created:

- [scoring-transport.ts](../src/lib/cricket/scoring-transport.ts): type-only contract with `readSnapshot(matchId)` and `applyOperation(matchId, expectedRevision, operation)` returning a typed snapshot/error result. Error message and optional code are retained; rejected requests can still throw.
- [supabase-scoring-transport.ts](../src/lib/cricket/supabase-scoring-transport.ts): singleton default and only production adapter using the existing authenticated Supabase client. Maps the existing operation to the exact original RPC arguments, including empty-object delivery for state operations. No business rules, retry policy or authorization replacement.
- [supabase-scoring-transport.test.ts](../src/lib/cricket/supabase-scoring-transport.test.ts): 8 adapter tests.
- [use-scoring.test.tsx](../src/lib/cricket/use-scoring.test.tsx): 11 hook/queue integration tests with injectable transports or a mocked Supabase client.

Modified [use-scoring.ts](../src/lib/cricket/use-scoring.ts): optional third transport argument defaults to the singleton; both snapshot read sites and the operation write use it. Existing two-argument callers are unchanged. Keep injected transport instances stable across renders. This roadmap is also updated with implementation status.

Before: scorer hook → direct Supabase RPC → existing backend checks/transaction → durable base/queue update.

After: scorer hook → scoring transport → default Supabase adapter → same RPC/checks/transaction → same durable base/queue update.

The queue still owns localStorage persistence, UUID creation, replay, five-second synchronization, conflict handling and pending-operation removal. The engine, permissions, authentication, UI and database are unchanged. The recovery action also uses the injected snapshot method, preserving its existing error and draft-export behavior.

### Actual validation results

| Command / check | Result |
|---|---|
| `npm.cmd test` (Windows equivalent of `npm test`) | **PASS: 374 tests across 61 files**, exit 0; includes all 355 original application tests plus 19 new tests |
| `npm.cmd run test:fixtures:db` | **PASS: 24/24**, exit 0, isolated PGlite harness; no production database connection |
| Combined tests | **398 passed = 379 baseline + 19 new** |
| `npm.cmd run build` | **PASS**, exit 0; client, SSR and Nitro Cloudflare-module output generated |
| PWA generation | **PASS**; final precache 73 entries, worker and Workbox output generated |
| `git diff --check` | **PASS**; Git reports normal Windows LF/CRLF conversion notices |
| Additional `tsc --noEmit` | **Not clean:** seven diagnostics in unchanged files; none in the Phase 1 files. An in-memory compiler comparison using the HEAD hook and excluding the four added files reproduced the same seven baseline diagnostics without changing the working tree. This is separate from the successful required build |

Tests cover exact RPC payloads for ball/undo/edit/state, snapshot identity, backend error identity/codes, operation IDs, expected revisions, network rejection, lost-response retry returning an already-committed snapshot, duplicate acknowledgment, both SCORE_CONFLICT and SQLSTATE 23505, queue order with revision advancement, offline scoring/undo across remount, durable pending retention, five-second timing, recovery reads and default adapter compatibility. All new transport calls are mocked; no production database is contacted.

The initial focused run had one new test-setup failure: an expression-bodied `beforeEach` returned the mock function as a cleanup callback. It was corrected to return nothing before the successful full run; no application behavior or existing assertion was changed to fix it.

Observed nonfatal output: Node's experimental localStorage notices in the test environment, Vite's tsconfig-path plugin recommendation, plugin timing notices and Nitro's inlineDynamicImports/codeSplitting warning. No dependency or build configuration was changed to suppress them.

The optional TypeScript check reports a missing scheduled-match RPC type, nullable values in tournament actions/platform settings, and incomplete existing tournament/team/match test fixture shapes. These are outside Phase 1 and are not repaired here. See [scheduled match editor](../src/components/cricket/scheduled-match-editor.tsx#L30), [tournament actions](../src/components/cricket/tournament-actions.tsx#L580), [tournament form test](../src/components/cricket/tournament-form.test.tsx#L21), [platform settings](../src/components/platform-settings.tsx#L78) and [shared test fixtures](../src/test/tournament-fixtures.ts).

### Scope, diff and limitations

The tracked application diff is limited to the scorer hook (11 insertions, 14 deletions), plus four new transport/test files and this roadmap update. The roadmap was already untracked before this phase, so ordinary `git diff` does not show its document changes. Pre-existing audit, architecture, output and temporary files remain intact. No changes to release branches, source outside the hook/new files, packages/lockfiles, auth, schema/migrations or deployment configuration; no commits or pushes.

This is a transport seam, not a local-first backend. Permission/global-setting calls and the existing derivation module still depend on the current application architecture. The adapter retains the existing RPC JSON-to-snapshot assertion rather than introducing runtime validation. Queue/retry limitations from the audit remain intentionally unchanged. Tests exercise lost responses using a simulated accepted snapshot; live Supabase network-failure testing was not performed. Phase 2 extraction, new storage, authority transfer and new runtimes require separate review/authorization.

**Next step:** review Phase 1 and its validation. If accepted, scope a small Phase 2 extraction of pure match types/derivation, with unchanged Cloud Mode behavior and parity tests. Stop here until review.

## 9. Phase 2A implementation record

Scope: pure match types and derivation only, based on checkpoint bd7e1a8 on feature/local-first. Earlier Phase 1 review instructions above are historical. No commit or push is part of this phase.

### Extraction and compatibility

Created:
- [match-types.ts](../src/lib/cricket/match-types.ts): MatchJson, MatchRow, LiveState and Derived. The record intentionally retains the exact existing persisted field names, nullable fields and administrative metadata to avoid data transformations or a widespread consumer migration. The generated schema remains separate; a compile-time equality assertion checks structural drift. This duplicated storage shape is deliberate and must be maintained when generated types change.
- [match-derivation.ts](../src/lib/cricket/match-derivation.ts): getLive, configOf, battingSide, teamName, teamPlayers and derive. Function bodies are unchanged from the checkpoint.
- [match-domain-cases.ts](../src/lib/cricket/match-domain-cases.ts): shared test-only scenarios with explicit expected results and a complete match fixture; never imported by application code.
- [match-derivation.test.ts](../src/lib/cricket/match-derivation.test.ts): 14 scenarios in jsdom.
- [match-domain.node.test.ts](../src/lib/cricket/match-domain.node.test.ts): runs those same 14 assertion bodies in a separate Node process and checks the transitive source dependency graph, including type imports.

Modified:
- [match.ts](../src/lib/cricket/match.ts): compatibility re-exports plus the existing realtime React hook. Consumers retain their imports. The hook body is unchanged.
- [match-stage.ts](../src/lib/cricket/match-stage.ts): changes only its JSON type import to the pure type module; this removes the last generated-database dependency in the derivation graph.
- This roadmap: implementation, validation and deferred risks.

Before: consumers imported a mixed React/Supabase/realtime module containing derivation and a generated MatchRow alias. Derivation used the engine and a stage helper with a generated JSON type import.

After: existing consumers use the same facade; pure callers can directly import derivation/types. The pure graph consists only of match-derivation, match-types, match-stage and engine. Dependencies point toward the engine, with no circular imports. React, database mappings, storage and transport remain outside this graph. Existing type-only imports in offline scoring remain valid through the facade; no consumer migration was needed.

The engine, scoring transport, Supabase adapter, operation IDs/revisions, queue ordering, localStorage format, synchronization timing, authentication, permissions, realtime behavior and UI are unchanged. No tournament aggregation, repository contracts or new runtime was introduced. Supabase remains the only production scoring adapter.

### Validation evidence

- Focused tests: 16 passing top-level tests, including 14 jsdom scenarios, one real Node subprocess running the same 14 scenarios, and one dependency-boundary test. Scenarios cover empty/normal innings, boundaries, wides/no-balls, configurable over lengths, wicket caps, last-man batting, chase completion, defended totals, ties, Super Overs, deciding toss, cancelled matches and toss selection.
- The type equality assertion is checked by TypeScript; ordinary Vitest does not type-check it. No diagnostics occur in the new files.
- A read-only comparison against git show bd7e1a8 confirmed exact extracted function bodies and realtime hook body, normalizing only line endings. Rules were neither rewritten nor fixed.
- First full application run: 390 passed across 63 files (374 checkpoint tests plus 16 new tests). Database integration: 24/24 passed using isolated PGlite, with no production database access. Combined: 414 passing top-level tests. Node's internal 14 assertions are not counted again in that total.
- TypeScript --noEmit: the same seven baseline diagnostics and no new diagnostics. These remain in scheduled-match-editor (missing RPC typing), tournament-actions and platform-settings (nullable strings), tournament-form test and tournament-fixtures (incomplete generated-record fixture shapes). These unrelated files were not edited.
- The first Node-environment test attempt failed before test collection because the shared test setup references window. The final test executes pure modules in a Node subprocess instead; the shared setup and Vitest configuration remain unchanged. The subprocess uses existing TypeScript transpilation and an assertion bridge, without installing dependencies or mocking browser globals.
- Runtime coverage is Node plus jsdom, not a real mobile browser, Electron, IndexedDB or local PostgreSQL integration. No broader browser/runtime parity claim is made.

### Deferred technical debt (not fixed in Phase 2A)

1. Five-second repeated synchronization attempts remain, without bounded backoff/circuit breaking.
2. Requests still lack bounded timeouts.
3. navigator.onLine remains an imperfect connectivity signal.
4. Runtime snapshot validation remains assertions/partial checks rather than a validated protocol boundary.
5. Potential stale in-flight responses during scoring hook lifecycle changes require separate review.
6. Recovery and synchronization concurrency require explicit serialization/cancellation design.
7. localStorage persistence, quotas, failure handling and multi-tab limitations remain.
8. Cloud-dependent permission/account/feature checks can still impede local operation during outages.
9. Structural record compatibility requires keeping the independent domain record and generated schema aligned; the added type assertion detects drift but does not validate network JSON.

These are architectural risks, not evidence of any particular production outage cause.

### Recommended Phase 2B scope

Historical recommendation, now completed at 72e7926: extract only pure scoring operation/snapshot/draft types and deterministic replay from the browser persistence module, keeping localStorage adapters, queue timing and transport behavior unchanged. Add replay/undo/conflict compatibility and dependency-boundary tests before considering repository contracts. No IndexedDB, desktop packaging, database changes or authority protocol implementation was included.

### Final command results and change summary

- npm test: PASS, 390 tests / 63 files, exit 0 (final run 68.00 seconds).
- npm run test:fixtures:db: PASS, 24 tests, exit 0, isolated PGlite.
- npm run build: PASS, exit 0; Nitro Cloudflare-module production output and PWA worker generated, final precache 74 entries. No deployment occurred.
- git diff --check: PASS. Normal Git LF/CRLF conversion notices only.
- node node_modules/typescript/bin/tsc --noEmit: exit 1, seven documented baseline diagnostics, zero new diagnostics.

Windows used npm.cmd. Initial PowerShell redirection surfaced stderr warnings as NativeCommandError despite successful runner output; final application/build commands used cmd redirection and explicitly returned exit 0. Existing localStorage experimental, Vite/plugin and Nitro warnings remain; no configuration was changed to hide them.

Diff scope: five new domain/test files, two existing source files modified, and this roadmap updated. No existing tests were removed or assertions weakened. Existing audit/output/tmp files remain intact. No package/lockfile, UI, authentication, schema/migration, deployment configuration, release branch, commit or push changes. Rollback is limited to removing this phase's added modules/tests and restoring its facade/type-import changes from bd7e1a8; no data rollback is required. Do not remove unrelated untracked files.

**Phase 2A complete; stop for review.**

## 10. Phase 2B implementation record

Status reconciliation: this implementation and its review are complete and committed at 72e7926. The no-commit statements, pre-commit rollback guidance and stop-for-review instructions below describe the original implementation task, not the current checkpoint.

Checkpoint verified before edits: feature/local-first at **7553533**, containing reviewed/committed Phase 1 and Phase 2A. Working tree had only unrelated untracked audit, output and tmp files. Checkpoint baseline: 390 application tests plus 24 database tests (414 total), seven known TypeScript diagnostics.

### Files and module boundaries

Created:
- [scoring-types.ts](../src/lib/cricket/scoring-types.ts): ScoreSnapshot, ScoreOperation and ScoreDraft, preserving every property, union, nullability and array shape. Imports only the existing engine Delivery and Phase 2A MatchRow types.
- [scoring-replay.ts](../src/lib/cricket/scoring-replay.ts): the existing replay reducer, moved without changes. No storage, network, authentication or rule duplication.
- [scoring-replay.test.ts](../src/lib/cricket/scoring-replay.test.ts): ten focused tests, including shared-input Node/jsdom output comparison and differential replay against checkpoint 7553533.

Modified:
- [offline.ts](../src/lib/cricket/offline.ts): retains browser persistence and re-exports the original public types/replay. Persistence function bodies remain unchanged.
- This roadmap: checkpoint, implementation, validation, risks and rollback.

Before: scoring consumers imported types, replay and localStorage helpers from one module, whose MatchRow type passed through the mixed match facade.

After: pure callers import scoring-types/scoring-replay directly. Their transitive graph is scoring-replay -> scoring-types -> match-types/engine; no persistence, React, Supabase, generated database types or browser APIs. Existing callers continue importing offline without changes. The scoring transport's existing type-only imports through the facade remain compatible and erased at runtime; changing transport imports is unnecessary for this extraction.

### Preserved semantics

Replay still reduces operations in queue order, deduplicates additions by delivery ID (not operation ID or sequence), edits/removes matching delivery IDs, applies match patches, clears results on operations, and clears deciding-toss results on undo/edit. Empty queues return the original snapshot. Replay does not increment revisions or enforce conflicts: those remain responsibilities of the unchanged hook/backend. It intentionally retains patch behavior, including an explicit revision patch, instead of introducing new validation.

The existing crease:score:v1:user:match key, serialized base/queue envelope, operation IDs, pending queue, localStorage read/write behavior and draft validation remain unchanged. No migration is needed. Existing use-scoring, scoring-transport, Supabase adapter, permissions, realtime, UI, RPCs and engine are untouched.

### Tests and actual validation

New tests cover deterministic non-mutating replay, ordered queued additions/edits/undo, duplicate delivery versus operation/sequence behavior, deciding toss invalidation, state patches, revision preservation, missing deliveries, exact legacy JSON round trips, facade/type compatibility and an acyclic pure dependency graph including type imports. Ten input queues produce identical complete serialized snapshots in jsdom and a real Node subprocess, and match the original checkpoint reducer. The Node subprocess has a bounded timeout and no browser globals. This is scenario consistency, not certification of real mobile browsers or future storage adapters.

Existing hook tests remain unchanged and verify SCORE_CONFLICT/23505 stops, retained pending operations, lost-response retries, duplicate responses, acknowledged revision advancement, offline undo/remount and synchronization timing. These passed in the full suite.

| Command | Result |
|---|---|
| npm.cmd test | PASS: **400 tests across 64 files**, exit 0, final run 78.26 seconds |
| npm.cmd run test:fixtures:db | PASS: **24 tests**, exit 0, isolated PGlite only |
| Total | **424 passed = 414 checkpoint + 10 new** |
| npm.cmd run build | PASS, exit 0; existing Nitro output generated |
| PWA generation | PASS; 74 precache entries, worker/Workbox generated |
| node node_modules/typescript/bin/tsc --noEmit | Seven existing diagnostics, zero new; exit 1 is the documented baseline condition |
| git diff --check | PASS; normal LF/CRLF notices only |

The first focused/full attempt exposed an unavailable localStorage global in the new persistence test. The test now uses an isolated in-memory storage double, matching existing hook-test practice; application code and existing assertions were not altered. Existing Node localStorage experimental and build/plugin warnings remain. No production database was contacted and no deployment occurred.

### Risks and rollback

All Phase 2A deferred risks remain: five-second retries, missing request deadlines, navigator.onLine reliability, runtime snapshot validation, stale in-flight scoring responses, recovery/sync concurrency, localStorage quotas/multi-tab limitations and cloud permission dependencies. Pure replay is speculative state projection, not an authoritative transaction or permission boundary. The compatibility test intentionally retains the original reducer's permissive behavior. Domain record/schema type drift remains guarded by Phase 2A's compiler assertion. Differential tests require checkpoint 7553533 to remain available in the local Git history.

Rollback before commit: restore only this phase's offline facade changes from 7553533 and remove only the three Phase 2B added files; revert this section/status update if desired. No persisted data, schema, package, storage key or serialized-format rollback is needed. Preserve unrelated untracked files. No staging, commits, pushes, dependency changes, migrations or release-branch changes were performed.

Recommended next increment, subject to separate authorization: define a narrow test/contract plan for the next domain boundary and inventory remaining browser/transport coupling. Do not begin repository contracts, authority protocols, storage adapters or Phase 3 automatically. **Stop after Phase 2B for review.**

Final comparison: an in-memory TypeScript compiler check against 7553533 confirmed identical diagnostics (file, position, code and message): seven baseline errors, zero new. Normalized source comparisons also confirmed that replay and persistence function bodies are unchanged from that checkpoint. Final working-tree verification retained only the documented Phase 2B changes and unrelated pre-existing untracked files.

## 11. Phase 2C — Standings dependency isolation

Status: **completed, reviewed and committed at 696c454. Phase 2 overall remains incomplete.** No Phase 3 work has begun. The pre-commit implementation record below is historical.

### Pre-edit checkpoint and baseline

Verified branch feature/local-first and HEAD 72e7926. The working tree initially contained only unrelated untracked CREASE_CODEBASE_AUDIT.md, output/ and tmp/; these were preserved.

Before editing, npm.cmd test passed 400 tests across 64 files (90.61 seconds), and npm.cmd run test:fixtures:db passed 24 isolated PGlite tests: 424 checkpoint tests. The pre-edit TypeScript check returned the documented seven diagnostics. No unexpected checkpoint difference was found.

### Changes and boundaries

- [tournament.ts](../src/lib/cricket/tournament.ts): replaced the mixed match facade import with direct imports from match-derivation and match-types. The entire production change is two import lines replacing one. Calculation bodies, exports, signatures, sorting and consumer imports are unchanged.
- [tournament-domain.test.ts](../src/lib/cricket/tournament-domain.test.ts): added 16 tests covering explicit numerical expectations, checkpoint differential parity, Node/jsdom consistency and transitive dependency isolation.
- This roadmap: reconciled outdated Phase 2B review wording with committed checkpoint 72e7926 and recorded this increment.

Before: tournament -> match facade -> React/Supabase plus pure derivation.

After: tournament -> match-derivation -> engine/match-stage; type dependencies -> match-types -> engine. The complete five-module graph is acyclic and contains no framework, generated database, browser, persistence or transport dependency. Existing consumers still import tournament without changes.

### Parity evidence and acceptance

All Phase 2C acceptance criteria passed:

1. Eight explicit outcome scenarios cover defended totals, completed chases, incomplete innings, missing toss, regulation ties, pending Super Overs, Super Over winners and deciding toss winners.
2. All-out NRR uses the full quota; chase NRR uses actual legal balls. Mixed four/six-ball-over results use each match's own configuration.
3. Tests distinguish points/NRR/wins ordering from points/wins/NRR and preserve alphabetical fallback. Abandoned results award configured no-result points (or legacy tie-point fallback) without adding NRR data. Super Over runs remain excluded from regulation NRR.
4. A source comparison against 72e7926 verifies all non-import declarations are identical after normalizing line endings.
5. Nine match inputs and six standings inputs produce equal complete outputs in current jsdom, current Node and checkpoint Node. The differential loader reads checkpoint tournament, engine, stage and derivation sources from Git. It redirects the checkpoint's mixed match import to that checkpoint's exact derivation exports, avoiding unrelated React/realtime initialization; no cricket calculation is mocked.
6. An AST traversal includes type imports/re-exports, rejects unexpected dependency edges and host APIs, and checks cycles across the complete standings graph.

### Actual validation

| Command/check | Result |
|---|---|
| Focused new and existing standings tests | PASS: 19 tests across 2 files (16 new, 3 existing) |
| npm.cmd test | PASS: 416 tests across 65 files, exit 0; 95.41 seconds |
| npm.cmd run test:fixtures:db | PASS: 24 isolated PGlite tests, exit 0 |
| Total | 440 passing = 424 checkpoint + 16 new |
| node node_modules/typescript/bin/tsc --noEmit | Exit 1: exactly the seven pre-edit diagnostics; zero new |
| npm.cmd run build | PASS, exit 0; client, SSR and Nitro cloudflare-module build |
| PWA generation | PASS: final precache 74 entries; worker and Workbox generated |
| git diff --check | PASS; ordinary Windows LF/CRLF notices only |

Pre/post TypeScript output matches by file, line/column, error code and diagnostic text: scheduled-match-editor.tsx (30,48) TS2345; tournament-actions.tsx (580,9) TS2322; tournament-form.test.tsx (21,7) TS2739; platform-settings.tsx (78,74) TS2322; tournament-fixtures.ts (4,106) TS2322, (7,87) TS2741 and (8,93) TS2322. These baseline issues were not modified.

Existing experimental localStorage, Vite plugin and Nitro code-splitting warnings remain. No dependencies or configuration were changed to suppress them. No existing tests/assertions were removed or weakened. Database tests used the in-memory harness only; no production database access or deployment occurred.

### Limitations, remaining work and rollback

Node/jsdom scenario agreement is not certification of real-device persistence or future adapters. Differential tests require Git and checkpoint 72e7926 in local history. Existing localeCompare behavior remains unchanged; these scenarios do not establish identical collation across all runtime locales. The legacy matchOutcome status semantics are preserved rather than tightened.

All previously documented retry, timeout, connectivity, validation, lifecycle, storage and cloud-permission risks remain deferred. Summaries, awards, playoffs, settings, scoring hooks, repository contracts and runtime adapters were not modified. Phase 2 still requires remaining domain isolation and application-service contracts.

Historical next-increment recommendation, now implemented in section 12: isolate the tournament-summary dependency/type boundary, preserving its full exported record shape, player identity, ranking and eligibility behavior with checkpoint, Node/jsdom and boundary tests. Awards/playoffs and repository contracts remain separately scoped. Do not begin Phase 3.

Rollback before commit: restore only the tournament import change from 72e7926, remove only the new tournament-domain test and revert this task's roadmap edits. No persisted format, schema or data rollback is needed. Preserve unrelated untracked files. No staging, commits, pushes or release-branch changes were performed.

## 12. Phase 2D — Pure tournament-summary dependency and type isolation

Status: **completed, independently reviewed, committed and pushed at a62682c. Phase 2 overall remains incomplete.** The implementation-stage evidence below is historical; Phase 2E is separately recorded in section 13. No Phase 3 work is authorized by this record.

### Baseline and scope

Verified feature/local-first, HEAD 696c454 and the local origin/feature/local-first tracking reference at 696c454. No network fetch was performed. Phase 2C is reviewed and committed at that checkpoint. Initial working tree contained only the unrelated untracked audit, output/ and tmp/ artifacts, which remain preserved.

Before edits, the application suite passed 416 tests across 65 files and isolated PGlite passed 24 tests, totaling 440. TypeScript reported the documented seven diagnostics.

Created:
- [tournament-types.ts](../src/lib/cricket/tournament-types.ts): complete independent TournamentTeam interface, including all ten required fields and nullable captain, vice_captain, logo_url and short_name.
- [tournament-summary-domain.test.ts](../src/lib/cricket/tournament-summary-domain.test.ts): 17 tests, self-contained synthetic fixtures, type-contract assertions, Node/jsdom execution and transitive dependency checks.
- [checkpoint snapshots](../src/lib/cricket/__snapshots__/tournament-summary-domain.test.ts.snap): ten complete expected outputs from checkpoint 696c454, including full derived match state and every leaderboard.

Modified:
- [tournament-summary.ts](../src/lib/cricket/tournament-summary.ts): direct pure match derivation/type imports, pure team type import and backward-compatible type re-export. No function/calculation body changed.
- This roadmap: reconciles the Phase 2C checkpoint and records Phase 2D.

### Before/after boundaries and compatibility

Before: summary -> mixed match facade -> React/Supabase; summary -> generated database team type; summary -> standings/engine/stage.

After: summary -> match-derivation, standings, engine and match-stage; type edges -> match-types and tournament-types. Match derivation/standings ultimately depend only on engine and stage; match-types references engine types. The complete seven-module graph is acyclic and excludes React, Supabase, generated schema, browser APIs, persistence and transport, including type-only edges.

TournamentTeam remains exported from the original summary module. All existing consumer imports and signatures remain compatible. Independent compile-time equality checks compare the whole team shape with the generated row, including required nullable properties. Vitest alone does not check these assertions; the TypeScript check does. No runtime record conversion or new validation was introduced. TournamentPlayer, TournamentDelivery and Partnership remain in the now-pure summary module to avoid unnecessary moves.

A read-only source comparison against 696c454 confirmed every remaining non-import declaration/body identical after excluding only the replaced team alias/re-export and normalizing line endings/BOM. No cricket rules, standings, awards, playoffs, hooks, transport, RPC, auth, permissions, persistence, UI, schemas, dependencies or deployment configuration changed.

### Test evidence

Ten complete-output snapshots cover empty input, two-match player aggregation with overlapping names, four/six-ball configurations, extras, credited/missing fielding, completed/live/scheduled/abandoned/cancelled status, nullable IDs and absent team records, playoff-node behavior and Super Overs. Golden files were captured with the original checkpoint source, not inferred from the extraction. During test development a misspelled no-ball fixture value was corrected; the affected golden outputs were recaptured by temporarily loading the exact checkpoint summary and restoring the extracted source in a finally block. Final tests do not read Git history or regenerate expectations.

Additional tests assert team-scoped identity, runs/boundaries/wickets/dismissals, average eligibility, zero-run squad members, ranking fallback and two-decimal formatting, scheduled qualifier eligibility, cancelled-stage exclusion, and exclusion of Super Over deliveries from player statistics. Existing numerical bonus-threshold, comparator, undo/correction and fielding tests were not modified and remain passing. A playoffNode alone enables decider logic but does not establish series eligibility without the existing stage title; this behavior is explicitly preserved.

All ten inputs execute the current implementation in both jsdom and a real Node subprocess with no browser globals. Node uses installed TypeScript transpilation and a restricted module loader; v8 output serialization preserves undefined/non-finite values rather than losing them through JSON. An AST graph traversal covers imports and re-exports, including types, disallows unexpected edges/host identifiers and checks cycles.

### Actual validation

| Command/check | Result |
|---|---|
| Focused summary/domain/rankings/Super Over tests | PASS: 49 tests across four files |
| npm.cmd test | PASS: 433 tests across 66 files, exit 0; final run 74.54 seconds |
| npm.cmd run test:fixtures:db | PASS: 24 isolated PGlite tests, exit 0 |
| Total | **457 passing = 440 checkpoint + 17 new** |
| npm.cmd run build | PASS: client, SSR and Nitro cloudflare-module production build |
| Final PWA generation | PASS: 74 precache entries, service worker and Workbox generated |
| node node_modules/typescript/bin/tsc --noEmit | Exit 1: exactly seven existing diagnostics; zero new |
| git diff --check | PASS; ordinary Windows line-ending notices only |

An in-memory compiler-host comparison against the checkpoint summary, excluding new files from the baseline roots, verified identical diagnostic files, positions, codes and messages. Locations remain scheduled-match-editor (30,48) TS2345; tournament-actions (580,9) TS2322; tournament-form.test (21,7) TS2739; platform-settings (78,74) TS2322; tournament-fixtures (4,106) TS2322, (7,87) TS2741 and (8,93) TS2322.

Early boundary tests correctly failed while imports were not yet replaced. Early new-test typing errors (fixture spelling and unchecked indexes) were corrected. The first full suite running alongside build/compiler/database jobs hit three existing UI-test 5-second timeouts (platform-admin, platform-users-ui and tournament-page); the final full run passed without modifying those tests or timeout settings. Resource contention is a plausible explanation, not a proven cause. Existing experimental localStorage, Vite plugin and Nitro warnings remain.

No production database was contacted. No existing test/assertion was deleted or weakened. No staging, commits, pushes, release-branch changes or deployment occurred.

### Risks, outstanding Phase 2 work and rollback

The independent team shape must track schema evolution; compile-time equality guards drift but does not validate external JSON. Snapshot fixtures establish selected-scenario parity, not every possible cricket input. Large snapshots deliberately retain complete outputs and should not be blindly updated. Node/jsdom agreement is not real-device, IndexedDB, Electron or PostgreSQL-adapter certification. Existing localeCompare ordering remains locale-sensitive. The AST boundary test uses a strict dependency allowlist and known host-identifier denylist, not a general sandbox or security proof.

Previously deferred five-second retries, unbounded request duration, navigator.onLine limitations, runtime snapshot validation, stale in-flight responses, recovery/sync concurrency, localStorage multi-tab/quota issues and cloud-dependent authorization remain unchanged.

**Recommend a read-only final Phase 2 architectural assessment after independent Phase 2D review, not automatic closure.** Match/scoring/standings/summary isolation is now covered. Remaining approved Phase 2 scope includes assessment of awards, fixture/playoff and settings dependency boundaries and application-service/repository contracts. Their completion is not implied here; inventory what is already pure and scope only necessary follow-ups. Command/event/authority protocol implementation remains Phase 3 and has not begun.

Before commit, rollback only this phase's summary import/type edits to 696c454, remove its two new TypeScript files and its single new snapshot file, and revert only its roadmap changes. Preserve unrelated files and other snapshots; do not delete directories wholesale. No data, schema, persisted format or runtime migration needs reversal. Stop for independent review.

## 13. Phase 2E — Pure match-award dependency isolation

Status: **completed, independently reviewed, committed and pushed at 9de4e33. Phase 2 overall remains incomplete.** The implementation-stage evidence below is historical; Phase 2F is recorded separately in section 14. Phase 3 has not begun.

### Checkpoint and assessment

Verified branch `feature/local-first`, HEAD `a62682c` and local upstream tracking reference `origin/feature/local-first` at `a62682c`. No network fetch was performed. Phase 2D is independently reviewed, committed and pushed at that checkpoint. The initial working tree contained only unrelated untracked audit, output/ and tmp/ files, all preserved.

The read-only architectural assessment found no fundamental redesign necessary. Completed engine, match, replay, standings and summary graphs are independent. Remaining Phase 2 sequence:

1. Match-award dependency isolation — completed and reviewed at 9de4e33.
2. Playoff context/type isolation — Phase 2F, recorded below, preserving qualification and progression rules.
3. Settings resolution and event-selection isolation, preserving storage and UI adapters.
4. Narrow application-service/repository contracts grounded in existing operations.
5. Final read-only closure assessment against the original Phase 2 scope.

Fixture generation is already host-independent; random scheduling and its wall-clock search budget must not be confused with deterministic scoring replay. No fixture changes are included. Authority protocol semantics and persistent adapters belong to later phases.

Before any edits, the application suite passed 433 tests across 66 files (81.93 seconds), isolated PGlite passed 24 tests, and TypeScript returned exactly the seven documented diagnostics. Baseline total: 457.

### Files and dependency structure

- Modified [match-award.ts](../src/lib/cricket/match-award.ts): replaced one mixed-facade import with direct imports of derive and MatchRow from the existing pure modules. This is the entire production change: two import lines added, one removed.
- Added [match-award-domain.test.ts](../src/lib/cricket/match-award-domain.test.ts): 22 focused compatibility, environment, source and dependency tests.
- Added [match-award-checkpoint.json](../src/lib/cricket/match-award-checkpoint.json): approximately 31 KB of self-contained inputs, complete expected outputs and original checkpoint source. This single fixture avoids both large summary snapshots and a new runtime Git dependency.
- Updated this roadmap: reconciles Phase 2D status and records assessment, implementation and validation.

Before: award -> mixed match facade -> React/Supabase/browser auth storage, plus tournament summary.

After: award -> match-derivation + tournament-summary; type edge -> match-types. The complete graph contains eight modules: award, engine, match-derivation, match-types, match-stage, tournament-summary, tournament-types and tournament. It is acyclic and has no React, Supabase, generated database, browser, persistence or transport dependencies, including type imports and re-exports.

Every non-import declaration, calculation body and signature matches `a62682c` after line-ending normalization. The stored original source was separately checked against Git. Existing callers retain their imports. Player identity, contributions, ranking, shared ties, eligibility, return shape and Super Over/deciding-toss handling remain unchanged. No award publication/revision check, UI, hook, realtime, permission, RPC, persistence or schema changes were made.

### Checkpoint provenance and tests

Fourteen complete expected outputs were captured before the production imports changed. The capture loaded every calculation module from `git show a62682c`; the mixed facade resolved to its exact checkpoint match-derivation re-export, whose export was checked. No cricket calculation was mocked. The fixture's original award source was verified against the unchanged working file before capture.

The initial equal-points scenario used one-ball overs, which legitimately added an economy bonus to the bowler. Before extraction, that fixture was changed to six-ball overs and its output recaptured from the checkpoint, producing equal ten-point rankings resolved by runs. No expected output was regenerated from the extracted implementation. JSON round-trip equality was checked during capture; the outputs contain no lossy undefined or non-finite values.

Coverage includes completed/live/scheduled/abandoned/cancelled and empty matches; team-scoped and nullable-ID identity; boundaries/extras, batting/bowling/fielding contributions and missing fielding credits; exact shared ties; equal-point tie-breaking; regulation ties; required and completed Super Overs; and required/resolved deciding tosses. Explicit assertions check numerical contributions, eligibility and exclusion of Super Over statistics. Existing bonus-threshold, fielding and comparator tests remain unchanged.

The tests deliberately preserve status-based eligibility even for synthetic incomplete delivery histories marked completed; this extraction adds no new completion rule. All fourteen current calculations execute in jsdom and a real Node subprocess using installed TypeScript and a restricted module loader. V8 serialization preserves the complete Node output. Normal test execution does not use Git, generate snapshots or rewrite fixtures.

The boundary test traverses static imports/re-exports including types, requires the exact eight-module graph, detects cycles, and rejects dynamic imports, import-equals and known host identifiers. Source comparison uses stored checkpoint declarations; an independent implementation-time Git comparison also passed. Compile-time assertions verify the public argument types.

### Actual validation results

Validation jobs ran sequentially; no tests or timeout settings were weakened.

| Check | Result |
|---|---|
| Focused award/domain/rankings/Super Over tests | PASS: 57 tests across four files |
| `npm.cmd test` | PASS: 455 tests across 67 files; 83.16 seconds |
| `npm.cmd run test:fixtures:db` | PASS: 24 isolated PGlite tests |
| Combined | **479 passing = 457 checkpoint + 22 new** |
| `node node_modules/typescript/bin/tsc --noEmit` | Exit 1: seven baseline diagnostics, zero new |
| `npm.cmd run build` | PASS: client, SSR and Nitro cloudflare-module production build |
| Final PWA generation | PASS: 74 precache entries; service worker and Workbox generated |
| `git diff --check` | PASS; ordinary Windows LF/CRLF notices only |

The complete pre/post TypeScript output strings are identical, including files, line/column positions, codes and full messages:

- scheduled-match-editor.tsx (30,48): TS2345, missing generated edit_scheduled_match RPC typing.
- tournament-actions.tsx (580,9): TS2322, nullable string.
- tournament-form.test.tsx (21,7): TS2739, missing platform metadata in fixture.
- platform-settings.tsx (78,74): TS2322, nullable string.
- tournament-fixtures.ts (4,106): TS2322, optional platform fields in tournament fixture.
- tournament-fixtures.ts (7,87): TS2741, missing vice_captain.
- tournament-fixtures.ts (8,93): TS2322, optional platform fields in match fixture.

No failed or intermittent test occurred during Phase 2E implementation. During its subsequent independent review, the first full run had one 5-second timeout in tournament-page.test.tsx:111 (keeps the public route read-only even for a signed-in owner). The isolated file passed all 13 tests, and a subsequent full run passed all 455 tests across 67 files without test or timeout changes. The timeout cause was not established. Existing experimental localStorage, Vite plugin/timing and Nitro code-splitting warnings remain. Intermediate PWA stages reported 71 entries; the final build reported 74. No dependencies or configuration were changed to suppress warnings. No production database access or deployment occurred.

### Risks, rollback and next review

Selected fixtures establish behavioral parity, not exhaustive proof over all inputs. Locale-sensitive sorting remains unchanged. Node/jsdom tests do not certify real-device or future storage-adapter behavior. The source graph allowlist/identifier checks are architectural guardrails, not a general security sandbox. The captured source should change only after an intentional behavior review. Existing retry, timeout, runtime validation, localStorage and cloud-permission limitations remain deferred; publication revision checks remain the existing backend responsibility.

Rollback before commit: restore only this phase's award import change from `a62682c`, remove only its new test and checkpoint fixture, and revert only its roadmap edits. Preserve unrelated untracked files. No schema, data, persisted-format or consumer migration is involved.

Recommended next increment after independent review: playoff context/type dependency isolation, with unchanged calculation bodies and generated-record compatibility tests. Do not begin it automatically. No staging, commits, pushes or release-branch changes were performed. **Stop after Phase 2E for independent review.**

## 14. Phase 2F — Pure playoff context and type isolation

Status: **completed at 27fa265. Phase 2 overall remains incomplete.** This section records the Phase 2F implementation; Phase 2G is recorded separately below.

### Checkpoint, preparation and baseline

Verified `feature/local-first`, HEAD and local upstream tracking reference at `9de4e33`; no network fetch was performed. Phase 2E is reviewed, committed and pushed at that checkpoint. Initial working tree contained only the unrelated untracked audit, output/ and tmp/ files, all preserved. Architecture, roadmap, playoff calculations/consumers, honours selection, hook, pure match/standings/summary modules and generated record shapes were inspected before editing.

Pre-edit validation:

- First default `npm.cmd test`: 453 passed, two 5-second timeouts: [platform-admin.test.tsx](../src/test/platform-admin.test.tsx#L16), owner/admin navigation test; [platform-users-ui.test.tsx](../src/test/platform-users-ui.test.tsx#L17), recoverable-deletion test. Their focused rerun passed all five tests.
- Second default full run: 453 passed, two 5-second timeouts: the same users UI test and [tournament-page.test.tsx](../src/components/cricket/tournament-page.test.tsx#L111), public-route read-only test. This run briefly overlapped the baseline compiler check; no source had changed.
- `npm.cmd test -- --maxWorkers=2`: all **455 tests across 67 files passed**, 178.29 seconds. Only invocation concurrency was reduced; no configuration, assertions or timeout settings changed. This establishes a passing pre-edit application baseline, not a proven explanation for the earlier timeouts.
- Isolated PGlite: **24 passed**. Baseline total **479**. TypeScript returned exactly the seven documented diagnostics before edits; complete output was retained for exact comparison.

### Changes and dependency boundaries

- Modified [playoffs.ts](../src/lib/cricket/playoffs.ts): import `derive` and `MatchRow` directly from existing pure modules; replace the three generated context record aliases with `TournamentRow`, existing `TournamentTeam`, and `TournamentGroup`.
- Extended [tournament-types.ts](../src/lib/cricket/tournament-types.ts): full 26-field tournament and five-field group interfaces. Reuse `MatchJson` rather than duplicate the recursive JSON definition. Existing team interface is unchanged.
- Added [playoffs-domain.test.ts](../src/lib/cricket/playoffs-domain.test.ts): 39 tests, including 28 full checkpoint-output cases and 11 numerical/structural, type-contract, environment, source and boundary tests.
- Added [playoffs-checkpoint.json](../src/lib/cricket/playoffs-checkpoint.json): approximately 100 KB of self-contained base records, case inputs, full outputs and original playoff/honours source. Complete node states intentionally include their match records; no separate large snapshot tree or runtime Git requirement was introduced.
- Updated this roadmap with Phase 2E review status/history and this Phase 2F record.

Before: honours -> playoffs -> mixed match facade -> React/Supabase/browser initialization; context types -> generated database module. Playoffs also used pure standings, stage and summary types.

After: honours -> playoffs -> match-derivation, standings and stage; type edges -> match-types, tournament-types and tournament-summary. Their transitive edges lead to engine and existing pure match modules. The complete honours graph contains nine modules (eight from playoffs): honours-matches, playoffs, tournament, tournament-summary, tournament-types, match-derivation, match-types, match-stage and engine. It is acyclic, including type-only imports/re-exports, with no React, Supabase, generated database, browser API, persistence or transport dependencies.

No honours source change is needed. Its existing format-aware selection now benefits from the pure graph. Existing hook/UI consumers retain the same imports and structurally identical `PlayoffContext`. Persistence, synchronization, RPC payloads and the default Supabase runtime remain unchanged.

### Compatibility and checkpoint provenance

All calculation bodies, signatures, other declarations and exported return shapes are identical to `9de4e33` after excluding imports and substituting only the three context type names. The source test retains the original checkpoint source and compares every other declaration. Honours source is checked unchanged in full. Production diff is limited to two files: 47 inserted lines and five removed lines, entirely imports and record typing.

Exact compile-time equality checks compare full tournament, group, team and context shapes against generated rows, including required properties, nullability, recursive JSON and unrestricted persisted string fields. No narrower format enum, optional field, data conversion or runtime validation was introduced. Vitest transpilation alone does not establish these contracts; the compiler check is required.

Before any production edits, a one-time in-memory loader read calculation sources using `git show 9de4e33`. It mapped only the mixed match facade to that checkpoint's exact derivation re-export (verified in the facade). No cricket calculation was mocked. All 28 full outputs were captured from those checkpoint sources. Capture asserted JSON round-trip equality, so undefined or non-finite values were not silently lost. Embedded original playoff source was independently compared with Git. A subsequent fixture formatting-only change was verified with deep equality; no output was regenerated from the extracted implementation.

Cases cover league/group qualification, points and alphabetical ranking fallback, incomplete and missing group/team records, nullable match metadata, tied/no-result/cancelled/scheduled matches, six-seed byes and group separation, complete single-elimination and IPL progression, live/paused/innings-break states, mismatched/stale fixtures, first matching node selection, revision-valid/stale abandoned decisions, pending/won Super Overs and pending/resolved deciding tosses. Honours cases cover all four IPL nodes, single-elimination semis/final, legacy fallback and cancelled/obsolete exclusions. Existing exhaustive 2–32-team bracket tests, standings ranking/NRR tests, hook RPC tests and Super Over tests remain unchanged.

Current calculations run in jsdom and a real Node subprocess. Node rebuilds each draw with the current `makeDraw`, then executes qualification, group completion, result resolution, honours selection, node lookup and group separation. V8 serialization preserves full output shapes for environment comparison. This is scenario consistency, not real-device or future-adapter certification. The AST boundary test traverses static type/value imports and re-exports, detects cycles and rejects unexpected modules/dynamic imports/known host identifiers.

### Validation

- Focused playoff/domain/hook/honours/Super Over/standings run: **90 passed across six files**.
- Final `npm.cmd test` with normal default concurrency: **494 passed across 68 files**, 69.46 seconds, exit 0. All 455 checkpoint application tests preserved; 39 added. This also executes the strengthened Node draw-rebuild check added after the first focused run.
- `npm.cmd run test:fixtures:db`: **24 passed**, isolated PGlite only, exit 0. Total **518 = 479 checkpoint + 39 new**.
- `node node_modules/typescript/bin/tsc --noEmit`: exit 1, **seven baseline diagnostics, zero new**. Entire pre/post output strings match exactly, including filenames, line/column positions, codes and complete messages.
- `npm.cmd run build`: exit 0; client, SSR and Nitro Cloudflare-module production build passed. Final PWA generation passed with **74 precache entries**, service worker and Workbox generated. Existing Vite/plugin and Nitro warnings remain; no dependency or deployment configuration was changed.
- `git diff --check`: passed, with ordinary Windows LF/CRLF notices only. New files were also checked for trailing whitespace.

Unchanged diagnostics: scheduled-match-editor.tsx (30,48) TS2345; tournament-actions.tsx (580,9) TS2322; tournament-form.test.tsx (21,7) TS2739; platform-settings.tsx (78,74) TS2322; tournament-fixtures.ts (4,106) TS2322, (7,87) TS2741 and (8,93) TS2322. No unrelated repairs were made. Baseline timeouts above and the historical Phase 2E review timeout are disclosed; their causes are not established. No post-edit test failure has occurred.

### Risks, rollback and remaining Phase 2 scope

Independent record shapes must track schema changes; equality tests detect type drift but do not validate incoming JSON. Selected checkpoint cases and source parity preserve existing behavior without correcting permissive legacy cases (including first matching node selection and status-derived conflicts). Locale-sensitive sorting remains unchanged. The strict graph allowlist/identifier checks are architectural guardrails, not a security sandbox or proof against every possible computed host access. Browser storage, concurrency, retry/timeouts, runtime snapshot validation and cloud-dependent permission risks remain deferred.

Rollback before commit: restore only this increment's playoff imports/context aliases and tournament-type additions from `9de4e33`, remove only its new test and checkpoint fixture, and revert only its roadmap changes. Preserve unrelated untracked files. No persisted-format, schema, data or consumer migration needs reversal.

Next, after independent review: narrowly scope settings resolution and event-selection dependency isolation. Application-service/repository contracts and final read-only closure assessment remain outstanding under the approved Phase 2 roadmap. Fixture algorithms, authority protocols, storage adapters and Phase 3 are not part of this increment. No staging, commits, pushes, migrations, production database access, release-branch changes or deployment occurred. **Stop after Phase 2F for independent review.**


## 15. Phase 2G - Pure settings resolution and event-selection isolation

Completed and integrated into feature/local-first at **68fc49a**. Implemented from **27fa265** in an isolated worktree; the following is its historical implementation record. Phase 2 overall remains incomplete. No service/repository contracts or Phase 3 implementation. The worktree initially selected main; it was switched to the exact checkpoint before edits. Original checkout, release branch and unrelated untracked files were preserved.

### Implementation and compatibility

- Extracted [presentation defaults and normalization](../src/lib/presentation-settings-domain.ts), [animation defaults and normalization](../src/lib/cricket/tv-settings-domain.ts), [nullish global fallback resolution](../src/lib/global-settings-domain.ts), and [final-match classification](../src/lib/cricket/tournament-presentation-domain.ts). Existing modules retain public exports and host responsibilities. Presentation global-key lookup remains in the host wrapper; the pure resolver accepts the resolved base explicitly.
- Highlight and player selection import existing match-derivation and match-types modules directly. Calculation bodies, event priority and tracker behavior are unchanged.
- Hooks, subscriptions, storage keys, save operations, feature restrictions, audio, rendering, queries, permissions and transport are unchanged. Legacy caught/stumped inheritance still applies before explicit per-event overrides. Invalid persisted JSON and null retain fallback behavior. No new validation/coercion of global values was introduced.
- [Compatibility tests](../src/lib/settings-domain.test.ts) use [captured checkpoint source](../src/lib/settings-checkpoint.json), obtained with git show before production validation. Tests require no runtime Git access. Fourteen compact raw-settings cases compare full presentation/animation outputs, including invalid values, boundary durations and dismissal opt-outs; additional tests cover nullish values, base precedence, fresh objects, exact selection declaration parity, transitive static type/value dependency boundaries, and real Node/jsdom consistency. Existing event-selection tests provide numerical/scenario coverage.

### Validation

- Final focused run: **36 passed across five files**, including real Node parity; 20 new tests total.
- npm.cmd test: **514 passed across 69 files**, including all 494 existing application tests.
- npm.cmd run test:fixtures:db: **24 passed**, isolated PGlite only. Total **538**, preserving all 518 checkpoint tests.
- TypeScript: exactly the seven baseline diagnostics, complete output comparison unchanged after correcting new test typing; zero new diagnostics.
- git diff --check passed. Production build result recorded below.
- No intermittent test failure occurred. Initial focused invocation could not write the shared dependency Vite cache under the sandbox; authorized rerun passed. Dependencies were reused through a worktree junction, with no manifest or lockfile changes. No assertions or timeout settings changed.

### Self-review, risks and rollback

Reviewed production diff and host/pure dependency graph. Pure roots depend only on relative domain modules, including engine, match types/derivation and match-stage; no React, browser persistence or cloud initialization is reachable through static imports. Compatibility facades preserve consumer imports. Tests compare selection declarations exactly apart from imports. Static graph checks are guardrails, not a security sandbox. Selected normalization cases do not certify arbitrary hostile objects or real-device storage behavior. Existing permissive global fallback typing and storage/permission limitations remain unchanged.

Rollback: restore only the six modified production modules from 27fa265, remove the four new domain files and the two new test/fixture files, and revert this roadmap section and Phase 2F completion note. No schema, persisted-data or consumer migration is required. Preserve unrelated files; do not reset the checkout wholesale.

Recommended next increment: independent read-only Phase 2 closure/dependency assessment, then separately scope any remaining service/repository contract work. Do not begin Phase 3. No staging, commits, pushes or deployment. Stop for approval.

Final build: npm.cmd run build passed (exit 0), including client, SSR/Nitro and PWA generation. Existing tsconfig-paths and inlineDynamicImports warnings remain; no build configuration changes. Final focused suite: 36 passed. Final self-review found no changes to event-selection declarations, host hooks or feature gates beyond the documented extraction boundaries.


## 16. Phase 2H - Tournament read repository contracts

Completed at **2c01533**, including the Windows line-ending validation follow-up. Implemented from **68fc49a**; the following is the historical record. Phase 2 overall remains incomplete; no Phase 3 implementation. Workspace security required isolation. The tool selected main initially; the clean isolated worktree was switched to the exact checkpoint before edits. The main checkout, release branch and unrelated untracked files remain untouched.

### Scope and compatibility

- Added [tournament-repository.ts](../src/lib/cricket/tournament-repository.ts): type-only TournamentReadResult and TournamentReader.readTournament(tournamentId). Reuses TournamentRow, TournamentTeam, TournamentGroup, MatchRow and TournamentDelivery without duplicating generated schema types.
- The result matches the existing hook's inferred data type exactly: nullable tournament, mutable record arrays, and boolean schemaPending. Loading/undefined and query lifecycle state are not repository results. Errors reject rather than becoming partial success.
- Public data remains public even when consumed by a management page. Returned records grant no management/scoring rights. Existing is_tournament_owner/can_score checks and backend enforcement remain separate. No private management read contract is invented.
- Separate Supabase reads do not constitute a transactionally consistent snapshot. There is no new revision, cursor, consistency claim or authority grant.
- Existing order is retained: teams/matches by id, groups by name, deliveries by match_id/innings/seq in successive 50-match batches. Missing tournaments remain null; missing competition_format or groups-schema errors PGRST205/42P01 retain schemaPending fallback. The nominal type does not validate incomplete legacy wire rows.
- No hook wiring, query, UI, auth, transport, dependency, schema, storage or runtime changes. Exactly two customer-facing editions remain unchanged; Supabase compatibility is not a third edition.

### Tests and self-review

[tournament-repository.test.ts](../src/lib/cricket/tournament-repository.test.ts) adds 12 tests: compile-time exact hook-result and reader-signature equality, missing tournament, legacy row preservation, both groups fallback codes, record/order preservation, five fetch-error cases, and transitive static dependency checks plus empty runtime output. Tests execute the existing hook query function with mocked host dependencies; they are not a new repository adapter. Compact runtime fixtures deliberately exercise incomplete legacy records; full shape compatibility is checked by TypeScript.

Self-review confirms only the new contract/test and roadmap are intended changes. The contract imports only pure domain types, emits no runtime implementation and has no production consumers. Existing pagination and public-management UI tests remain in the focused run. No assertion or timeout changes.

### Remaining contract inventory and phase boundary

| Area | Remaining Phase 2 responsibility | Phase 3 or later responsibility |
|---|---|---|
| Tournament management | Operation-specific read/write boundaries for creation/settings, teams/rosters/groups, fixtures/scorer assignment, playoff context/draw/progression/tie decisions, awards and shared presentation. Avoid generic unrestricted CRUD. | Versioned command/event payloads and authoritative acceptance semantics. |
| Atomic commit | Declare all-or-nothing ownership of raw state, revision, receipt, audit/event and outbox; no external I/O inside acceptance; notify only after commit. | Canonical hashes, duplicate ID/hash handling, receipt formats, sequence/epoch checks, rollback conformance and test-only transactional models. Persistent adapters later. |
| Capability/authority | Explicit actor, installation, tournament scope, operation and verified policy/authority inputs; not UI booleans. | Phase 3 authority protocol; Phase 4 signed credential verification and authorization policy. |
| Assets | Scoped asset identity/metadata and retrieval contract, separate from renderer URLs and browser File objects. | Local asset storage, transfer, availability/preflight and recovery adapters. |
| Outbox/change feed | Separate accepted durable events, pending client commands, post-commit observation and publication. | Ordering, cursors, deduplication and acknowledgment protocols in Phase 3; publisher/recovery implementations later. |

Existing ScoringTransport is still a cloud transport seam, not a transactional repository. The device draft queue is not a durable accepted-event outbox, and realtime cache invalidation is not a replayable feed. Device preferences and online-only platform administration stay outside ordinary tournament writes.

### Validation and limitations

Validation results are recorded below. Type assertions require the compiler; Vitest transpilation alone cannot establish compatibility. No production database was accessed. Mocked query tests do not prove backend permissions, concurrent snapshot consistency or real-device behavior. Static import checks are architectural guardrails, not a security sandbox.

### Rollback and next increment

Before commit, remove only the two new contract/test files and revert this section and the Phase 2G status reconciliation. No data-format, consumer, database or adapter rollback is needed. Preserve unrelated files.

Next, after independent review: inventory exact existing tournament mutation input/result/error contracts and choose one operation-specific boundary. Do not implement atomic protocols or broad service frameworks automatically. Phase 2 closure still requires the remaining reviewed ports. No staging, commits, pushes or deployment; stop for approval.

Validation record:

- Focused repository/pagination/public-management tests: 27 passed across three files (12 new contract tests).
- Full application suite with unchanged source represented as LF working copies: 526 passed across 70 files; all 514 checkpoint application tests preserved. Native exit-code confirmation recorded in the final check below.
- Isolated database suite: 24 passed. Total: 550, preserving all 538 checkpoint tests.
- TypeScript: seven baseline diagnostics, zero new; full baseline/post-change output comparison identical. The inferred result equality assertion compiles.
- Production build: confirmed exit 0; client, SSR/Nitro and PWA generation passed, with 74 final precache entries. Existing plugin and code-splitting warnings remain.
- Initial full run: 524 passed, two existing Phase 2G source-parity tests failed. Focused reproduction identified CRLF checkout bodies versus LF embedded fixtures in settings-domain.test.ts. Normalizing only the two unchanged working-copy source files to LF made the full suite pass; no assertions, timeout settings, Git configuration or committed source content were changed. Checkout formatting was restored afterward. At that point fresh CRLF checkouts retained the test portability limitation; the separately approved validation follow-up below resolves it.
- PowerShell stderr redirection reported NativeCommandError for existing warning output despite passing suite/build summaries. Build was repeated with explicit native exit-code propagation and passed. This is disclosed separately from test failures.
- Initial sandbox invocation could not write the shared dependency Vite cache; authorized execution used the existing dependency installation without package/lockfile changes.

Final native exit-code confirmation: npm.cmd test passed, exit 0, 526 tests across 70 files. Final git diff --check and new-file whitespace checks passed. Only the two new contract/test files and roadmap remain as intended changes; temporary checkout-formatting changes were restored.

### Phase 2H validation follow-up (5 December 2026)

- Changed only the shared normalization helper used by the two existing source-parity cases in settings-domain.test.ts: normalize CRLF to LF on both inputs before the existing import removal and trim. Exact comparison of all remaining source is retained; no broad whitespace stripping or assertion weakening.
- Focused settings and tournament repository tests: **32 passed across two files**, exit 0.
- Full npm.cmd test on the normal Windows checkout: **526 passed across 70 files**, exit 0, 70.44 seconds. No temporary source line-ending conversions, timeout changes or Git configuration changes. Before/after SHA-256 checks confirm both compared production sources remain byte-for-byte identical, with CRLF endings.
- No intermittent test failures. The initial sandbox invocation could not write the shared dependency cache; the authorized rerun passed. Existing experimental localStorage warnings remain.
- Quick self-review and git diff --check passed. Existing Phase 2H contract/test files and unrelated files are preserved. Database/build/compiler checks were not repeated for this test-only follow-up; their earlier Phase 2H results remain recorded above. No staging, commit, push, deployment or further phase work.
- Rollback of this follow-up: revert only the one normalization-helper change and this follow-up record/status clarification.


## 17. Phase 2I - Tournament creation/configuration write contracts

Completed at **d047543**, implemented from **2c01533**. Both main feature/local-first and the existing isolated worktree were verified at this checkpoint; only the already isolated worktree was edited. Main checkout and unrelated files remain untouched. Phase 2 is not closed.

### Implemented boundary

[tournament-write-contracts.ts](../src/lib/cricket/tournament-write-contracts.ts) contains pure type-only TournamentConfiguration, CreateTournamentInput, TournamentWriteResult and named TournamentCreator/TournamentConfigurationUpdater interfaces. No production consumer is rewired.

The 12 base fields match the current form payload. Seven detail fields remain optional to preserve the conditional legacy-schema payload; omission differs from null. Creation adds created_by from authenticated identity. Results preserve select(id).single() rather than claiming a full row, receipt, revision or durable acknowledgment. Rules reuse existing JSON typing, including custom keys; enum strings and nullable fields are not narrowed. The contract is a bounded field surface, not a runtime exact-object validator.

Name trimming/nonempty validation, chronological dates, numeric controls, preserving existing rules and feature-restricted branding remain caller/backend responsibilities. Current creation requires getUser and backend authorization; configuration updates require separate management authorization. An input subject/id is not verified authority. Existing errors reject and retain message/code; the form still shows its existing generic fallback for unknown errors. No local authorization, transactional commit, idempotency, outbox or authority guarantee is implemented.

### Inspected operation inventory (remaining operations are not implemented)

| Operation | Existing input/result | Validation, permissions and errors |
|---|---|---|
| Creation/configuration | Form base fields plus conditional details; creation adds created_by; update filters tournament id; both select id | Nonblank trimmed name, date order, branding restrictions; authenticated creator and backend policies. Owner/admin management is subject to account access and tournament disabled/archived/deleted restrictions. Auth/query errors retain messages; unknown failure gets existing save fallback. |
| Team/roster | Name, nullable short/logo, color, validated players/captain/vice-captain; create adds tournament id, update filters team and tournament; selects id | validatePlayerRows, nonblank name; backend ownership. PGRST204 maps to leadership-schema guidance; other errors preserved. |
| Groups | save_tournament_group: tournament, nullable group id, name, selected team ids; caller ignores result | Nonblank name, UI excludes teams assigned elsewhere; RPC enforces permissions/validity. Errors use existing errorText. Deletion remains separate from saving. |
| Manual fixtures | Insert owner/tournament/team ids, copied team names/players, format/rules/stage, nullable date/time/venue; returns id | Distinct eligible teams, valid stage/group, sufficient roster. Separate assign_scorer(match,email) can fail AFTER fixture creation; do not promise atomicity. |
| Scheduled fixtures | edit_scheduled_match(match,expected score revision,date,time,venue); delete_scheduled_match(match); callers use success/error | Backend schedule/ownership/revision checks; edit PGRST202 maps to migration guidance. Existing generated-type diagnostic remains unchanged. |
| Generated fixtures | create_generated_fixtures(tournament,group,mode,target,context token,pairs,request id); returns ids, null normalized to [] | Owner check, stale preview token, request reuse/hash conflict, team-count/pairing/target validation. Missing RPC codes PGRST202/42883 map to migration guidance. Existing backend guarantees are not generalized to new contracts. |
| Playoffs | save_playoff_draw(tournament,draw,approve,token); decide_playoff_tie(tournament,node,team,reason,token); callers refresh; sync_playoff_fixtures returns count | Ownership/context token and domain validity remain backend concerns; sync requires approved draw and calculated ready/conflict nodes. PGRST202/42883/42P01 map to migration guidance. |
| Awards | publish_match_award(match,expected score revision); caller refetches award | UI rejects no performance data or uncredited fielding; backend permission/revision validation remains authoritative. Existing messages preserved. |
| Shared presentation | set_tournament_presentation(tournament,playing,seconds); void then refetch | Owner OR authorized scorer; seconds 5-10, non-null flags, completed final before playing. Existing UI feature gates and generic connection/migration failure message remain. |

Evidence: [form](../src/components/cricket/tournament-form.tsx), [team/group/fixture actions](../src/components/cricket/tournament-actions.tsx), [scheduled editor](../src/components/cricket/scheduled-match-editor.tsx), [fixture API](../src/lib/cricket/fixture-generator-api.ts), [playoff hook](../src/lib/cricket/use-playoffs.ts), [playoff UI](../src/components/cricket/playoffs.tsx), [award UI](../src/components/cricket/match-award.tsx), [presentation control](../src/components/cricket/honours-control.tsx), and existing migrations inspected read-only. Client-side checks are not a substitute for RLS/RPC authorization.

### Validation and self-review

Three focused contract tests check insert/update structural compatibility, bounded keys/nullability/signatures, AST comparison with the real form field inventory, pure dependency graph and empty emitted runtime implementation. Existing form tests supply behavior coverage. Focused run: **7 passed across two files**. Full application run: **529 passed across 71 files**. Isolated database tests: **24 passed**. Total **553**, preserving all 550 checkpoint tests. TypeScript output matches the seven baseline diagnostics exactly, zero new. Initial test startup hit sandbox Vite-cache permissions; authorized reruns passed without assertion or timeout changes. Build and final whitespace results are recorded below.

Self-review: no production queries, RPCs, schemas, authentication, UI, transport, dependencies or implementations changed. Exactly two customer-facing editions and the Supabase compatibility path remain unchanged. Types do not validate wire data or establish permission, durability or consistency. Structural assignability permits extra properties through variables, so future implementations still need explicit validation and payload selection.

### Remaining work and rollback

Next review one narrowly scoped team/roster or group contract, preserving its actual error and permission requirements. Remaining Phase 2 ports include fixtures, playoffs, awards, presentation, asset access and explicit commit/capability/authority/outbox/feed boundaries. Phase 3 owns versioned commands/events, canonical hashing, receipts, epoch/sequence rules and atomic conformance; adapters and credential verification belong to later phases. Do not begin them automatically.

Rollback: remove only the two new contract/test files and revert this roadmap section and Phase 2H completion reconciliation. No consumer/data/schema rollback required. No staging, commits, pushes or deployment. Stop for review.

Final validation: focused/full/database commands all exited 0. Production build exited 0, including SSR/Nitro and final PWA generation (74 precache entries). Existing tsconfig-paths, code-splitting and experimental localStorage warnings remain. git diff --check and new-file whitespace checks passed. Generated snapshot/route-tree formatting noise was restored after confirming identical content. Only the contract, test and roadmap are intended changes.


## 18. Phase 2J - Team, roster and group operation contracts

Completed at **40e79e4**, implemented from **d047543** in the existing isolated worktree. Phase 2 remains incomplete and Phase 3 has not started.

### Boundary and compatibility

[team-group-contracts.ts](../src/lib/cricket/team-group-contracts.ts) adds pure type-only team and group writer interfaces with named create, update and delete operations. Configurations reuse TournamentTeam/TournamentGroup fields, not generated database types or unrestricted patches. Team results preserve select(id).single(); group save returns the RPC UUID string, while group deletion returns an id object. Update/delete operations include both tournament and record IDs.

Roster and captain/vice-captain selection remain part of the existing whole-team save; no unsupported independent roster operation is invented. Nullable persisted leadership, nullable short name/logo, player order and legacy absence are preserved. Existing editor validation still requires nonempty, distinct trimmed leaders and unique nonempty player rows. PGRST204 retains the existing migration-guidance handling. No validator or error mapping is replaced.

Group create maps to the existing null-ID save; update supplies an ID. Empty membership and selected order remain valid. Members must be distinct teams in the same tournament and cannot belong to another group. The current save enables groups competition format; deletion does not imply that side effect. Team deletion retains the UI fixture restriction and existing backend group-membership cleanup; group deletion retains teams/matches. Existing not-found, membership, permission and schema errors remain unchanged.

Management authorization is required, not established by IDs or these types. Backend enforcement remains authoritative. There is no new atomicity, concurrency, authority, durability, receipt or outbox guarantee. No production consumer, query, RPC, schema, UI, authentication, dependency or deployment change. Exactly two customer-facing editions and the Supabase compatibility path remain unchanged.

### Validation and self-review

[team-group-contracts.test.ts](../src/lib/cricket/team-group-contracts.test.ts) adds 11 tests covering compile-time generated-schema compatibility, bounded configuration keys and signatures/results, actual team-editor field inventory, legacy leader absence, player ordering and existing validation errors, transitive dependency boundaries and empty emitted runtime code.

- Focused contract/team-editor/tournament-page tests: **31 passed** across three files.
- Full application rerun: **540 passed** across 72 files, exit 0. All 529 checkpoint application tests retained.
- Isolated database suite: **24 passed**, exit 0. Total **564**, preserving all 553 checkpoint tests.
- TypeScript: **seven unchanged diagnostics**, exact baseline/post-change output comparison; zero new diagnostics.
- Initial full run: 537 passed and three existing tests failed (playoff Node/jsdom parity, recoverable platform-user deletion, public tournament read-only behavior). The three files passed separately (**55 tests**), then the unchanged full suite passed. No assertions or timeouts were weakened. Intermittence remains a validation risk; no underlying cause is claimed.
- Production build and final whitespace checks are recorded below. Shared dependency-cache access required authorized execution; no packages or Git configuration changed.

Self-review confirms a type-only domain boundary with no production imports of the new contract. TypeScript structural compatibility does not validate runtime payloads or permissions; interfaces alone cannot enforce error semantics. Backend integration/concurrency guarantees remain outside these tests. Generated test/build line-ending noise is removed only after checking equality with checkpoint content; unrelated files are preserved.

### Remaining work and rollback

Next recommended increment: separately review narrowly scoped scheduled-fixture operation contracts against the existing revision/error semantics. Other remaining Phase 2 boundaries include generated fixtures, playoffs, awards, shared presentation, assets and explicit commit/capability/authority/outbox/change-feed responsibilities. Phase 3 owns versioned protocols, canonical hashes, receipts, epoch/sequence rules and atomic conformance; persistent adapters and credential verification remain later work. Do not start automatically.

Rollback: remove only the new team/group contract and test and revert this section plus the Phase 2I completion reconciliation. No consumer, data or schema rollback is required. Nothing staged, committed, pushed or deployed; stop for approval.

Final validation: production build exited 0, including SSR/Nitro and PWA generation (74 precache entries). Existing plugin/code-splitting/localStorage warnings remain. Final diff and new-file whitespace checks passed. Only the roadmap and two new contract/test files are intended changes.


## 19. Phase 2K - Manual and scheduled fixture contracts

Completed at **343c76b**, implemented from **40e79e4** in the existing isolated worktree. Phase 2 remains incomplete; Phase 3 has not started.

[fixture-write-contracts.ts](../src/lib/cricket/fixture-write-contracts.ts) defines ManualFixtureCreator, ScheduledFixtureWriter and separate FixtureScorerAssigner interfaces using existing MatchRow domain fields. Manual creation preserves all 16 submitted fields and the selected-id result. Scheduling retains nullable date/time/venue; editing requires the expected score revision, while deletion has no invented revision argument. SQL void operations map to Promise<void>, not a receipt or row. Generated database types currently omit the scheduled-edit RPC; its existing diagnostic is not repaired here.

Existing manual validation requires distinct eligible teams, selected group membership for group matches, supported other-stage selection, sufficient rosters and ordered roster slicing. Existing rules/custom JSON and tournamentStage remain intact. Nullable stored IDs remain storage-compatible; types alone do not establish team eligibility. Scorer assignment is explicitly separate: creation can succeed even when assignment fails. Assignment requires match-owner authority, an existing account and backend email normalization; duplicate assignment remains ignored.

Scheduled edit/delete require authenticated match-owner or tournament-owner permission, scheduled status and no recorded deliveries. Editing preserves stale-revision rejection. Missing-record, permission, status, query and email errors retain their current semantics; PGRST202 editing guidance remains in the existing UI. These interfaces do not verify authorization, implement validation, or add transaction, durability, revision increment or receipt guarantees.

### Validation and review

[fixture-write-contracts.test.ts](../src/lib/cricket/fixture-write-contracts.test.ts) adds three tests covering generated insert compatibility, exact source payload inventory, scheduling nullability, operation signatures/results, transitive dependency isolation and empty runtime emission. Existing tournament-page tests provide focused consumer coverage.

- Focused: **16 passed** across two files.
- Application: **543 passed** across 73 files; all 540 checkpoint tests retained.
- Isolated database: **24 passed**; total **567**, retaining all 564 checkpoint tests.
- TypeScript: seven baseline diagnostics, exact output equality and zero new diagnostics.
- No test failures or assertion/timeout changes. Existing experimental localStorage warnings remain. Shared dependency-cache access used authorized execution without dependency changes.

Self-review: only new contracts/tests and roadmap are intended changes; no production rewiring, query/RPC, validation, UI, authentication, schema, dependency or deployment changes. Exactly two customer-facing editions and the existing Supabase compatibility path remain unchanged. Structural types are not runtime validation; backend conformance and atomic protocols remain unimplemented.

### Remaining work and rollback

Recommended next increment: assess generated-fixture operation contracts separately, without implementing generation or adapters. Remaining Phase 2 ports include playoffs, awards, presentation, assets and commit/capability/authority/outbox/feed boundaries. Phase 3 owns versioned protocols, hashes, receipts and atomic conformance.

Rollback: remove only the new fixture contract/test files and revert this section and Phase 2J completion reconciliation. No data or consumer rollback required. Do not stage, commit, push or begin another increment; stop for approval.

Final validation: all test commands exited 0. Production build exited 0 including SSR/Nitro and PWA generation. Existing plugin/code-splitting warnings remain. git diff --check and new-file whitespace checks passed. Generated formatting noise was restored only after content equality verification. Nothing staged, committed, pushed or deployed.


## 20. Combined remaining Phase 2 operation-contract milestone

Completed at **f0651df**, implemented from **343c76b**. The existing isolated worktree was already at the checkpoint with only unrelated temporary files. Phase 2K is complete. This milestone completes the requested operation-contract inventory, NOT Phase 2 architectural foundations or Phase 3.

### Implemented scope and evidence

[tournament-operation-contracts.ts](../src/lib/cricket/tournament-operation-contracts.ts) defines generated fixture preview/save, playoff context/draw/progression/tie decision, match award read/publication and shared presentation read/write ports. [asset-contracts.ts](../src/lib/asset-contracts.ts) defines existing logical asset slots, nullable metadata, byte content and a read-only access seam. No production consumer is rewired.

- Generated fixtures reuse FixtureContext, Pair and ScheduleMode and exactly match current service signatures. Existing owner checks, context token, request UUID reuse, payload/actor mismatch rejection, ordered returned IDs, null-to-empty fallback, 2..32 teams, 496-pair limit, roster/pairing/degree validation and migration error mapping remain in the existing implementation. This does not implement a new idempotency protocol.
- Playoffs reuse PlayoffContext/PlayoffDraw including nullable slots and playoff record. Save/decision require ownership and current tokens; progression also permits authorized playoff scorers. Existing draw/seed/dependency/approval validation remains. Saving replaces unstarted fixtures and clears decisions; started dependencies are protected. Tie decisions preserve participating team/reason/revision rules. Progression remains service-level: unapproved/no-work returns zero; otherwise delivery-derived winners are sent with the token and null count becomes zero. PLAYOFF_STALE and schema guidance remain unchanged.
- Awards expose publication intent (score_revision/published_at), never stored calculated winners. Public read can be null for stale/missing/non-completed data. Publishing requires can_score, completed match, matching revision and deliveries; caller performance/fielding/pending-sync restrictions remain. JSON compatibility does not validate wire data; malformed responses still require future adapter validation.
- Shared presentation preserves false/8 fallback with absent timestamp/identity, optional persisted metadata, integer 5..10 seconds, completed-final requirement when starting, owner-or-tournament-scorer permission, feature gates and existing generic UI errors. Writes return void, not receipts.
- Assets currently have no shared registry: tournament/team logos are nullable embedded/external strings, while custom horn audio is device-local. Identity therefore names these existing slots, not invented UUIDs or renderer URLs. Unknown metadata stays null; byte length describes returned content. Missing assets return null, access/decode/storage failures reject. Team scope must be checked by a future implementation; identity grants no permission. No upload/delete/transfer/hash/manifest/cache protocol is added. Existing image conversion/limits and audio limits/storage semantics are untouched. Device audio is not misrepresented as tournament-owned. Future adapter policy for external URL retrieval and legacy decoding remains unresolved.

Evidence inspected: [fixture API](../src/lib/cricket/fixture-generator-api.ts), [playoff service](../src/lib/cricket/use-playoffs.ts), [playoff UI](../src/components/cricket/playoffs.tsx), [award UI](../src/components/cricket/match-award.tsx), [presentation hook](../src/lib/cricket/tournament-presentation.ts), [honours controls](../src/components/cricket/honours-control.tsx), [logo conversion](../src/components/cricket/logo-upload.tsx), [device audio](../src/lib/cricket/match-audio.ts), generated database types and migrations 0010 through 0013. Existing SQL implementation guarantees are not generalized to these unimplemented ports.

### Validation and self-review

[tournament-operation-contracts.test.ts](../src/lib/cricket/tournament-operation-contracts.test.ts) adds six tests: exact existing service signature compatibility, bounded playoff inputs and results, publication JSON shape, presentation fallback, scoped asset identities/unknown metadata and transitive host-free dependencies with empty emitted runtime code. Focused contracts plus existing generator/playoff/honours consumers: **20 passed across four files**. TypeScript baseline/final output identical: seven existing diagnostics, zero new.

Self-review confirms only type-only ports, tests and documentation. Existing pure domain types are reused; generated schema/React/browser/storage dependencies appear only in tests or unchanged consumers, not contract runtime code. No queries, RPCs, validation, UI, database migrations, dependencies, adapters, synchronization, authority or outbox implementation changed. Exactly two customer-facing editions and Supabase compatibility remain intact. Interfaces express requirements, not verified authorization, atomicity or durability. Static type tests cannot establish backend conformance or safe external asset retrieval.

### Remaining foundations and rollback

The remaining Phase 2 work is a separately reviewed architectural-foundation increment: explicit atomic commit responsibilities, verified capability/authority inputs, post-commit notification and durable outbox/change-feed ports. Do not begin it automatically. Phase 3 versioned protocols, hashes, receipts and atomic conformance remain future work.

Rollback: remove only the two new contract files and their test, revert this section and Phase 2K reconciliation. No consumer, schema or data rollback. Preserve unrelated files. Nothing staged, committed, pushed or deployed; stop for approval.

Final validation: application suite **549 passed across 74 files**, isolated database suite **24 passed**, total **573**, preserving all 567 checkpoint tests. Both full suites ran once at the end and exited 0, with no failures or assertion/timeout changes. Production build exited 0 including SSR/Nitro and PWA generation. Existing plugin/code-splitting and experimental localStorage warnings remain. TypeScript output equality confirmed seven unchanged diagnostics. git diff --check and new-file whitespace checks passed. Generated formatting noise was restored only after checkpoint-content equality verification. Shared dependency access used authorized execution; no dependency or Git configuration changes.


## 21. Phase 2 architectural foundation contracts

Implemented from **f0651df** in the existing isolated worktree, pending independent architectural review. The operation-contract milestone is completed at that checkpoint. Phase 2 is NOT fully approved; Phase 3 has not started.

### Boundaries

[authority-foundation-contracts.ts](../src/lib/authority-foundation-contracts.ts) adds type-only request/authorization, atomic acceptance, accepted-event outbox, publication and private replay/observation contracts. Existing operation parameter tuples are reused rather than copied or widened into record patches. No runtime implementation or production wiring is added.

| Boundary | Required responsibility | Explicit exclusions |
|---|---|---|
| CapabilityVerifier | Authenticate actor/installation; resolve tournament/entity membership; verify operation-specific capability, entitlement and current policy/authority; bind evidence to exact request. Scoring distinguishes ball/undo/edit/state. | Caller identities, UI flags and structural TypeScript brands are not proof; no verifier/credential format implemented. |
| AtomicCommitBoundary | Prepare immutable validated request/read-set; recheck evidence, current policy, durable authority and expected state inside acceptance; commit raw state, revisions, receipt, audit/event and outbox together; complete only at host transaction completion. | No network/observer callbacks inside transaction, no computed cricket totals, no new envelope/hash/receipt/epoch/sequence format. |
| PostCommitNotifications | Wake observers only after commit; failures do not undo accepted state. | Not durable delivery or replay; no publication dependency on scoring. |
| AcceptedEventOutbox / OutboxPublisher | Durable pending accepted events; publish separately; acknowledge only verified durable receiver acceptance bound to scope/exact records. Preserve backlog when publication denied. | Not the existing ScoreDraft.queue of unaccepted commands. No standalone append outside acceptance, no acknowledgement from send attempt/Redis update, no audit deletion. |
| PrivateChangeFeed | Scoped authorized bounded replay, opaque cursor, explicit invalid/expired cursor failure, post-commit wake-up observation and idempotent unsubscribe. | Not public spectator data, realtime cache invalidation or a cursor format. Observe can miss/coalesce; replay/reconnect closes gaps. |

Opaque handles keep Phase 3 representations open; they are compile-time separation, not runtime security or usable wire records. prepare must snapshot/bind mutable incoming tuples rather than retain caller references. commit must revalidate even previously verified evidence to prevent stale authorization/read-set acceptance. Unknown commit outcome requires future receipt recovery; a rejected Promise alone does not prove rollback. Limits must be validated as positive/bounded by future implementations. Cursor scope/authority checks and acknowledgement binding are runtime obligations.

### Reconciliation with existing ports and adapters

- Tournament creation/configuration, teams/rosters/groups, manual/scheduled/generated fixtures, scorer assignment, playoffs, award publication and presentation all appear in the typed mutation inventory with unchanged input tuples. Their existing public return shapes remain unchanged; future service adapters translate internal receipts/results without rewriting today's interfaces. Read methods are not canonical writes. No-op playoff progression must not invent an accepted event.
- Existing ScoringTransport retains its cloud error/data union and expected match revision. The foundation uses its pure ScoreOperation shape through scoring-types, not the browser-dependent offline module. Existing patch compatibility is not permission to apply unrestricted fields: trusted validation must enforce operation kind/allowed fields. Existing queue retry/conflict behavior is unchanged.
- Public TournamentReader, playoff context, award and presentation reads remain separate public paths. They do not confer synchronization access. PrivateChange contains opaque private data and must never be fed directly to spectator projection output. Public projection redaction must remove identity/email/credential/administrative data. A public projection payload/schema is not invented here.
- AssetReader retains tournament/team scope checks and current-installation horn semantics. Public logos and local device audio do not imply private tournament-feed access; device audio preferences are not canonical tournament commits. No new asset writes or permission model are invented.
- Exactly two customer-facing editions remain: **Mobile PWA with IndexedDB** and **Desktop & TV with local PostgreSQL**. Cloud is the existing Supabase compatibility/authority path, not a third edition. Both local adapters must satisfy the same acceptance obligations, without cloud availability on scoring/commit paths.
- Mobile preparation can happen outside the transaction, but durable checks/writes must fit one active read-write transaction without unrelated awaits. PostgreSQL must use one scoped transaction and appropriate locks/isolation; deterministic lock order and expected-state checks must prevent concurrent stale acceptance. Neither adapter is implemented.

### Unresolved decisions / future conformance gates

Before persistent adapters are adopted, Phase 3 must define receipt/revision/event encodings, deduplication/hash rules, sequence/epoch enforcement, cursor retention/checkpoint recovery and receiver acknowledgement verification. Creation needs an explicit mapping from proposed local tournament ID/create-own delegation to the current cloud-generated-ID path. Existing standalone cloud matches require an explicit compatibility scope decision before local tournament-only acceptance; they are not silently assigned a tournament. Clock/expiry/revocation, capability policy and authority transfer/recovery remain separately reviewed work. Contract brands alone cannot prevent malicious casts or deserialization; trusted implementations must authenticate and scope every call.

Required future tests for BOTH adapters (not claimed by this milestone):

1. Inject failure after each state/revision/receipt/audit/outbox write; verify complete rollback, no notice/publication and unchanged prior revision. Crash/reopen around transaction completion and recover unknown outcomes by receipt.
2. Race two writers against the same base revision; permit only valid acceptance, reject stale preparation without lost updates. Exercise cross-match tournament dependencies, authority changes and permission revocation between prepare/commit.
3. Reject forged credentials/brands, actor/install/scope substitution, cross-tournament entity IDs, operation-kind escalation and mutated prepared inputs. Verify read/publish capability separation and stop observation after revocation.
4. Lose network and acknowledgements, restart publisher and retry: accepted local data remains available and pending; acknowledgement must match receiver durable acceptance and exact scope/records. Test retention without deleting audit history.
5. Replay after disconnected/coalesced notifications, subscribe/read races and restarts; reject cross-scope/obsolete cursors rather than silently skipping. Verify public projection redaction and no private feed exposure.
6. Preserve cloud compatibility including separate fixture/scorer operations and every existing result/error/fallback; no tests may assume a new interface retroactively makes old calls atomic.

### Validation / Phase 2 exit assessment

[authority-foundation-contracts.test.ts](../src/lib/authority-foundation-contracts.test.ts) adds six tests: complete mutation signature compatibility, untrusted/evidence separation with negative compile checks, atomic-result/notification separation, queue/outbox and acknowledgement distinctions, private cursor/observation boundaries, transitive host-free imports and empty emitted runtime. Focused foundation/operation/scoring-transport tests: **20 passed**. TypeScript baseline/final output exactly matches seven existing diagnostics; zero new. These are structural/architectural tests, not simulated proofs of database atomicity or authorization.

Exit assessment: pure extraction and operation inventory are checkpointed; foundation responsibility contracts are now supplied for review; production compatibility is retained with no rewiring. Future runtime conformance and unresolved protocol/adapter decisions remain explicitly deferred. **Independent architectural review is outstanding; do not mark Phase 2 fully approved.** No independent review is claimed by the self-review.

Self-review covered operation coverage, scope/identity separation, accepted-event vs pending-command distinction, no network in acceptance, public/private feed separation, both local database models and Phase 3 exclusions. No schemas, migrations, dependencies, UI, authentication behavior, production transports or adapters changed.

Rollback: remove only the foundation contract/test and revert this section plus operation-checkpoint reconciliation. No consumer, schema or data rollback. Preserve unrelated files. No staging, commit, push, deployment or Phase 3 implementation.

Final validation: **555 application tests across 75 files + 24 isolated database tests = 579 passed**, retaining all 573 checkpoint tests. Focused, full application and database commands exited 0 with no failures or assertion/timeout changes. TypeScript output equality confirms exactly seven baseline diagnostics and zero new. Production build exited 0 including SSR/Nitro and PWA generation. Existing experimental localStorage/plugin/code-splitting warnings remain. git diff --check and new-file whitespace checks passed; generated formatting noise was restored only after checkpoint-content equality. Shared dependency-cache execution was authorized, with no dependency or Git configuration changes. Only the foundation contract/test and roadmap are intended changes.


### Architectural review corrections (6 December 2026)

The read-only completion review found missing business-result propagation, missing no-change outcome and unclear opaque-handle composition. These corrections preserve all uncommitted foundation work from f0651df; independent architectural approval remains outstanding.

- OperationResults derives every existing writer's awaited return type, with scoring success reusing ScoreSnapshot (the existing transport success data), not the transport error union. Generic operation identity is retained through UntrustedMutation, PreparedCommit and CommitOutcome. Committed results contain the exact operation-specific business result alongside opaque receipt/revision/notice handles. There is no result decoding side channel, unsafe cast or duplicated result shape. Existing production contracts/consumers are untouched.
- CommitOutcome distinguishes committed, no-change and indeterminate completion. No-change is available only for existing syncPlayoffs no-ops; it returns the existing zero business result after authorization, authority and read-set revalidation, without state/revision/receipt/event/outbox writes or a notification. Other operations cannot silently skip acceptance. Preparation alone does not establish a final no-op against stale state. Expected validation/confirmed-rollback rejection remains failure, not no-change. Indeterminate completion exposes neither a fabricated result nor committed artifacts and requires future receipt recovery; unexpected host exceptions are not automatically proof of rollback.
- Trusted host composition owns issuance/resolution of verifier, prepared, authority, outbox, publication and feed handles. Receivers must validate issuer/instance compatibility and exact immutable request, actor, installation, scope, authority and read-set binding. Foreign, forged, stale or incompatible handles must be rejected. Shared TypeScript brands do not authenticate ownership. Handles cannot cross unrelated compositions or survive restart by deserialization/casting; validated rehydration/recovery remains future protocol work.

Three additional positive/negative compatibility tests cover all existing result types and scoring success; generic prepare/commit inference and wrong-result/wrong-operation substitution; no-change without receipt/notification and uncertainty without a business result. All six previous foundation tests remain, with signature assertions updated for the corrected contract. Focused tests: **23 passed across three files**. TypeScript comparison: exactly seven unchanged baseline diagnostics and zero new.

Self-review: no runtime machinery, adapters, credential verification, production rewiring, migrations or dependencies added. The two customer-facing editions and Supabase compatibility remain unchanged. An independently managed Supabase project remains a future cloud-integration objective, not part of these contracts or this correction. Runtime ownership, atomicity, no-change write suppression, rollback and recovery still require the previously documented conformance tests. Phase 3 receipt formats/hashes/deduplication/epochs/sequences remain deferred. Stop for final independent architectural review; Phase 2 is not marked approved.

Rollback of this follow-up: revert only the result/outcome generic additions, handle-ownership documentation, associated test adjustments/additions and this subsection; retain the pre-existing foundation milestone and unrelated files.

Correction validation: **558 application tests across 75 files + 24 isolated database tests = 582 passed**, preserving all 579 previous tests. Focused **23 passed**. All test commands exited 0; no intermittent failures or assertion/timeout changes. TypeScript baseline comparison is identical (seven existing diagnostics, zero new). Production build exited 0 including SSR/Nitro and PWA generation; existing plugin/code-splitting/localStorage warnings remain. Final git diff --check and new-file whitespace checks passed. Generated snapshot/route-tree formatting noise restored only after content equality verification. No staging, commits, pushes or deployment. Ready for final independent architectural review, not marked approved.


### Final review blocker correction (6 December 2026)

The final independent review identified one remaining Phase 2 blocker: no-change playoff progression still admitted nonzero numbers. NoChangeResult now requires literal 0; committed syncPlayoffs results remain number. The existing type assertion is narrowed, committed-number compatibility is asserted, and a negative compile-time test rejects a nonzero no-change result.

Validation: all 9 focused foundation tests passed. TypeScript output matches the seven saved baseline diagnostics exactly, with zero new diagnostics (including no unused negative-test directive). Tracked and new-file whitespace checks passed. The prior 582-test and build/PWA evidence remains historical; full build/database validation was not repeated for this type-only correction. The final review's sole blocker is resolved; no Phase 3 work was begun. No unrelated source changes, staging, commits, pushes or deployment.

## Phase 3 protocol foundations � implementation awaiting independent review

Phase 2 is approved at **27e3fd1** on `feature/local-first`. This supersedes the historical pending-review statements above; the final zero-only no-change correction is included in that checkpoint. Phase 3 reuses the existing isolated worktree at that checkpoint. Unrelated untracked files are preserved.

### Decisions and implementation

- [Protocol envelopes](../src/lib/protocol/protocol.ts) use explicit protocol/domain version 1. Commands retain all Phase 2 operation-specific argument tuples, with operation UUID, actor subject, client installation, capability reference, tournament scope, host/mode/epoch and expected tournament/match read-set revisions. Parsing rejects unsupported versions, unknown fields/operations, malformed nested values, scope/actor mismatches and redundant scoring/request identity mismatches. UUID envelope identities use lowercase canonical spelling. Parsed data is detached, not authenticated: a supplied capability ID, context token or host ID proves nothing.
- [Runtime shapes](../src/lib/protocol/shapes.ts) validate every operation's wire arguments and result shape. Trusted domain adapters must still validate entity membership, current policy, allowed scoring patch fields, legal cricket transitions, context freshness and complete affected read-sets. No cricket rules were copied or replaced. Void results encode as JSON null and decode to undefined; nullable business results remain null. Committed playoff progression remains number, while no-change remains exactly zero. Domain version 1 denotes this protocol's existing domain contract, not a change to the deployed cloud API.
- [Canonical serialization](../src/lib/protocol/canonical.ts) recursively sorts object keys by UTF-16 code-unit order; preserves array order and exact Unicode scalar sequences; uses ECMAScript finite-number JSON spelling and UTF-8 SHA-256 via local standards-compliant WebCrypto. It rejects negative zero, nonfinite numbers, undefined (including optional fields explicitly set to undefined), bigint, functions, symbols, unpaired surrogates, sparse/extended arrays, accessors, hidden properties, cycles and non-plain objects. Omit absent optional values explicitly. No implicit Unicode normalization, date conversion or field dropping occurs. Limits: 64 nesting levels, 100,000 visited values/keys and 1 MiB canonical bytes. These are protocol v1 bounds, not production performance certification. The hash covers the entire command, including identity, authority, capability reference and read-set, not only its argument payload.
- Accepted operation IDs are durably unique **within a tournament across epochs**, not per actor/device/epoch. Identical accepted retries return the original typed receipt even when their expected revision is now stale, after current access verification; they do not run the reducer or add events. Any changed bound field is conflicting ID reuse. Receipt lookup is likewise authorized and exact-hash-bound. Recovering an old receipt is observation, not new acceptance under an old authority. Receipt retention must cover supported retry/recovery windows; deleting the deduplication ledger while requests can recur is forbidden.
- No-change is NOT accepted and writes no receipt, revision, raw state, event or outbox, preserving Phase 2. Its retry is re-evaluation of the identical command/read-set, not recovery of a durable no-op receipt. A later canonical change makes that old read-set conflict, so the old no-op cannot silently become a mutation at a new revision. No-change/rejection do not durably reserve IDs; only accepted IDs receive durable conflicting-reuse protection. Callers must retain the original command while completion is uncertain, and allocate a new ID for a deliberate revised intent. This explicit distinction is necessary without adding a separate durable non-acceptance ledger. Indeterminate has no fabricated result/artifacts. A missing receipt is not proof that a real concurrent/in-flight transaction failed; real adapters must reconcile under their transaction/recovery process before retry.
- One accepted event per command, with event ID equal to operation ID in its separate event namespace. Events carry the validated command, typed receipt, resulting revisions and raw before/after audit changes. Undo/deletion must retain prior delivery facts in this private log. The tournament sequence increases once per accepted command and continues across cooperative authority transfers; no timestamp ordering or sequence reset. Each commit increments the tournament revision; affected existing match revisions increment exactly once, with read dependencies checked and unchanged read-only matches retained. New entity initialization and full domain mutation planning remain adapter responsibilities; the synthetic harness does not implement fixture creation or scoring.
- Event classification rejects gaps, stale base revision, wrong scope/host/epoch, inconsistent command/receipt/hash and conflicting late duplicates. The durable receiver must look up BOTH event identity and sequence, retain exact event hashes, and atomically advance its ledger/cursor with application. Missing old history requires verified checkpoint recovery; it is never a successful skip. Parsed receipts/events are not signed evidence. Ingestion must authenticate and revalidate domain effects rather than trusting arbitrary raw changes or a client-provided result. This module classifies; it does not synchronize or apply public projections.
- Cooperative transfer is a pure plan/guard requiring a frozen source, the exact verified cutoff and epoch+1 on a different host. Its boolean checkpoint prerequisite is a trusted orchestration input, NOT checkpoint authentication. The authority service must authenticate parties, verify all raw state/audit/receipts/outbox/assets and checksums through the cutoff, CAS the grant, and durably persist source surrender/destination activation. Lost-response retries recover that same grant; they cannot issue another epoch or unfreeze the source. No transfer service or credential verification is implemented. Forced takeover, offline partition recovery and restored-copy activation remain gated: preserve/quarantine divergent data and restore read-only until authorized reconciliation; never merge epochs or infer takeover from outage.
- Creation identity is explicitly gated in the reference acceptance boundary. The envelope reserves the proposed tournament UUID, but no adapter may accept creation until signed create-own delegation, uniqueness and cloud-generated-ID reconciliation are implemented and reviewed. Standalone matches cannot be silently assigned a tournament: manual creation with null tournament scope is rejected, and every existing match operation requires trusted tournament-membership verification. Production standalone Supabase behavior is untouched.

### Conformance and preserved boundaries

[ReferenceAuthority](../src/test/protocol-reference.ts) is a test-only copy-on-write model with private preparation ownership, immutable input binding, policy rechecks, fault points, operation-specific handler registry and exact receipt recovery. It has no production imports or database/network adapters. The [reusable conformance suite](../src/test/protocol-conformance.ts) accepts synchronous or asynchronous fixture operations so future IndexedDB/PostgreSQL suites can exercise actual transactions. Current modeled tests prove neither persistence across process crashes nor SQL isolation nor IndexedDB transaction lifetimes. The model's discarded staged copy confirms rollback; real host exceptions cannot automatically be classified as rollback.

There are still exactly two customer-facing editions: Mobile PWA/IndexedDB and Desktop & TV/local PostgreSQL. Supabase remains the unchanged compatibility path. Independently managed Supabase infrastructure without Lovable runtime dependency remains a future cloud-integration objective, not a deployment in this milestone. The publisher is absent from the acceptance path. The reference outbox holds accepted private events, never pending commands; public spectator projections remain separately redacted derived output. No credentials, migrations, database adapters, runtime synchronization, UI rewiring or Phase 4 implementation were introduced.

### Validation, limitations and rollback

Focused coverage includes all operation argument/result shapes, negative type assertions, canonical golden vectors and real-Node subprocess parity with the browser/jsdom suite, deterministic multi-command replay, duplicate/conflicting IDs, mutable input, policy changes, wrong/ frozen authority, match/tournament revision conflicts, no-change artifact suppression, lost completion and exact recovery, rollback after each modeled write, event gaps/duplicates and cooperative transfer prerequisites. Real browser/device qualification, signatures, grant issuance, persistence/crash recovery, domain adapter replay, bounded publisher delivery/acknowledgements, checkpoint format/retention and performance qualification remain explicit future gates. No claim of real database guarantees is made.

Final milestone validation: **638 application tests across 77 files + 24 isolated database tests = 662 passed**, preserving all 582 baseline tests and adding 80 protocol tests. Focused: **80 passed**. Full application/database validation ran once at milestone end, with no test failures, assertion weakening or timeout changes. TypeScript output exactly matches the seven existing baseline diagnostics (exit 2, zero new diagnostics). Production build exited 0 including SSR/Nitro and PWA generation (74 precache entries). Existing localStorage/plugin/code-splitting warnings remain. Tracked and new-file whitespace checks passed. Test snapshot and generated route-tree line endings were restored only after exact content equality apart from CRLF/LF was verified. Saved full evidence is in the worktree tmp/phase3 directory. No dependency, Git configuration or deployed behavior changes.

Strict self-review covered command/result correlation, immutable preparation across hashing, exact accepted retry binding, no-change read-set semantics, all modeled rollback points, receipt recovery, match/tournament revision ordering, authority fencing, event identity/gaps, canonical byte parity and private/public separation. The test-only harness and future trust/persistence obligations are explicit; no independent approval or database guarantee is claimed. **Ready for independent architectural review; Phase 3 is not yet approved. Do not begin Phase 4.**

Rollback: remove only the new protocol directory and protocol reference/conformance/fixture test helpers, and revert this Phase 3 roadmap section. No production consumer, data, schema, dependency or deployed-wire-format rollback is needed. Preserve the approved Phase 2 checkpoint and unrelated files. No staging, commits, pushes or deployment.

### Phase 3 independent-review corrections (pending targeted re-review)

All corrections preserve checkpoint `27e3fd1` and the existing uncommitted milestone. No production consumer, dependency, migration, credential verifier, database adapter or Phase 4 implementation was added.

- **Replayable atomic acceptance:** `validatePreparedEvent` is the shared synchronous structural/binding validator used both before reference-model publication and by asynchronous inbound `parseEvent`. The commit path uses its privately retained preparation/hash and compares the exact canonical command; it does not await WebCrypto inside a transaction. Receipt, event, revision and raw-change checks remain shared. A supplied preparation is trusted host evidence only, not authentication for untrusted callers. Malformed changes/results and byte/depth/node overflow discard all staged artifacts. Combined changes that individually fit but exceed the complete event limit are covered.
- **Internal state versus wire quotas:** aggregate model inspection/staging and domain read snapshots use JSON cloning without protocol message limits. Wire command/receipt/event boundaries retain canonical quotas. Four commits containing 400,000-character raw facts exercise accumulated raw state, receipts, events and outbox exceeding 1 MiB, subsequent acceptance, exact recovery and ordered replay. This test-only copying strategy is not a persistence implementation.
- **Asynchronous conformance:** factories and cleanup may be asynchronous; an optional adapter-owned barrier arms before concurrent requests. Both commits launch before either is awaited. Assertions require one acceptance, one conflict, one receipt/event/outbox entry, one revision/sequence increment and correct recovery for both requests. The original sequential conflict test remains. An asynchronous reference fixture exercises the barrier and lifecycle; neither it nor the synchronous model certifies database isolation.
- **Nonempty domain payloads:** typed fixtures cover ball/edit/undo envelopes, score snapshots, assisted run-outs, omitted and nullable wicket metadata, populated rosters/groups, historical deliveries, playoff slots and decisions. Invalid nullable run-out enums are rejected. These establish wire compatibility, not a replacement cricket reducer or proof of legal domain transitions.

Persistent adapters must still demonstrate real overlapping transactions, rollback at each actual database fault, transaction-completion acknowledgment, crash/reopen recovery, revocation, durable transfer fencing/grant recovery and authenticated replay. Barrier placement must not deadlock while holding database locks. Future initialization must clean up resources if it fails before returning a fixture. Existing no-change, uncertain completion, exact retry identity, authorization, authority and public/private boundaries remain intact. Customer editions remain Mobile PWA/IndexedDB and Desktop & TV/local PostgreSQL; cloud remains the compatibility path. No private protocol data is wired into spectator projections.

Correction validation: **111 focused protocol tests passed; 669 application tests across 78 files + 24 isolated database tests = 693 passed**, preserving the prior 662 tests and adding 31. The first full run alongside the build had one existing UI test exceed its 5-second timeout (668 passed); the complete retry without a concurrent build and with `--maxWorkers=2` passed all 669, exit 0. No assertions or timeouts were weakened. TypeScript output is exactly equal to saved Phase 3 baseline output: seven existing diagnostics, zero new diagnostics. Final production build completed with native exit 0, including SSR/Nitro and PWA generation (74 final precache entries). Existing plugin/code-splitting/localStorage warnings remain. The initial build generated outputs but PowerShell reported an ambiguous stderr-related status; the final run explicitly captured the native exit code. Tracked/new-file whitespace checks passed. Generated route-tree/snapshot noise was restored only after normalized content equality with the checkpoint was verified. Evidence is retained under `tmp/phase3/corrections-*`.

**Historical stop:** targeted independent re-review subsequently approved the corrections. Phase 3 checkpoint `366893d` is approved, as confirmed by the user for Phase 4. The original implementation performed no staging, commits, pushes or deployment.

## Phase 4 — unified offline authorization foundations (11 December 2026)

Continued from approved `366893d` in the existing isolated worktree; no production integration.
Shared deterministic policy, versioned ES256 offline credential verification, host-owned
opaque exact-command evidence, synchronous transaction-time revalidation, monotone clock
observation and a test-only Phase 3 authorized acceptance/recovery composition are implemented.
See [security decisions, permission inventory, limitations and rollback](./PHASE_4_AUTHORIZATION.md).

Both customer editions share this foundation. Production Supabase behavior is unchanged.
No issuance infrastructure (including staging), adapters, migrations, UI wiring, deployment
or Phase 5 work is included. Creation/standalone authority remains gated. Device proof,
authenticated revocation/time persistence and production validity periods remain release gates.

Validation completed sequentially after focused implementation checks:

- **182 focused authorization/protocol tests passed** (4 files).
- **740 application tests passed** (79 files), preserving all 669 baseline application
  tests and adding 71 authorization tests. The full suite ran once, with two workers and
  cache disabled. Vitest reports all passing; PowerShell reported status 1 after capturing
  existing native stderr/localStorage warnings. No failing test is reported, and no test
  assertion or timeout was weakened. This shell-status limitation is recorded rather than
  presenting it as a clean native-exit result.
- **24 database tests passed**, native exit 0. Total: **764 passing tests**, preserving the
  693-test Phase 3 baseline.
- TypeScript output exactly matches `tmp/phase3/corrections-tsc.txt`: seven existing
  diagnostics, zero new. Its nonzero exit remains the known baseline.
- Production build completed with explicitly captured native exit 0; SSR/Nitro and PWA
  generation succeeded, with 74 precache entries. Existing plugin/code-splitting warnings
  remain. Build and database commands used native redirection to avoid PowerShell stderr
  status ambiguity; the full application suite was not unnecessarily repeated.
- Tracked and new-file whitespace checks passed. Generated route-tree/snapshot line-ending
  noise was restored only after line content equality with HEAD was verified using UTF-8.
- Evidence: `tmp/phase4/focused-final.txt`, `full.txt`, `db.txt`, `tsc-final.txt`, `build.txt`.

Security self-review tightened exact trusted domain-command approval, nested entity scope,
protected score patch fields and strict known-state booleans. Tests cover both editions,
all permitted operation families, forged/foreign handles, tampering, scope and permission
escalation, time/expiry, known revocation, preparation/commit races, recovery privacy and
cloud-publishing expiry independence. No production consumer imports the new modules.

**Stopped for independent security review. Phase 4 is not independently approved.**
No staging, commits, pushes, deployment or Phase 5 implementation performed. Rollback and
remaining production security gates are detailed in the companion Phase 4 security note.

### Targeted Phase 4 receipt corrections

Independent review found two blockers: revocation could occur during asynchronous receipt
hashing without preventing disclosure, and accepted deletions could invalidate their own
receipt recovery and duplicate retries. Recovery now rechecks current authorization and
active authority synchronously after hashing and before lookup/disclosure. Duplicate
submissions check the same receipt policy inside acceptance, with the exact original hash.
Current access is still required, but receipt disclosure does not rerun mutation
preconditions against deleted entities. Recovery evidence cannot authorize a mutation;
submissions with no existing receipt still require full mutation authorization and
revision checks. Recovery and duplicates do not append events or touch the outbox.

Regressions cover state changes while hashing, team and scheduled-fixture deletion recovery,
renewal, role loss, conflicting operation IDs, missing receipts, and evidence separation.
Both editions retain the same policy and production paths are unchanged. See
[receipt authorization and adapter obligations](./PHASE_4_AUTHORIZATION.md#protocol-integration-and-adapter-obligations)
for the trusted ownership facts required to recover a deleted fixture as a match creator.

Validation: **192 focused authorization/protocol tests passed** (4 files) and **750 full
application tests passed** (79 files), both with explicitly captured native exit 0.
TypeScript output exactly matched the seven baseline diagnostics; zero new. Whitespace
checks passed. Reused the saved **24 passing database tests** and successful production
build/PWA evidence (74 precache entries) because no production path changed. Correction
logs are under `tmp/phase4/recovery-*`.

**Historical review stop:** Phase 4 was paused here for targeted security re-review. The subsequently approved checkpoint is `d52aeb8`; Phase 5 proceeds from that checkpoint without activating any production authorization path.
