# Phase 5: Mobile IndexedDB repository

**Status:** independently approved at `e1b7bf3`. Not activated in production. Review-stop and test details below are the historical Phase 5 record; see the [Phase 6 integration](./PHASE_6_MOBILE.md) for current workflow coverage. Supabase remains the production authority. The Mobile target remains a full tournament on one activated phone without a laptop or required cloud connection.

## Acceptance and security

The repository accepts detached commands bound to their exact canonical payload. Crypto stays outside the IndexedDB transaction. Acceptance rechecks current authority, capability, policy, expected revisions and domain facts; raw records, match/tournament revisions, receipt, audit, outbox and matching pending removal commit together. A request succeeding is not acceptance: transaction completion acknowledges, known abort rolls back, and lost completion requires exact retry or recovery. No browser completion event promises OS/power-loss durability.

Schema v3 migrates receipt identity to tournament plus operation ID across epochs. The old store remains on disk; current operations use the new scoped keys. Draft order is durable and cursors survive discards. Old rows without order get deterministic key order during migration, not invented arrival times. Query and discard check durable installation state in the same transaction. The explicit retry path only retries the current head without rewriting stale revisions or automatically discarding conflicts.

A later clock observation commits security state before readmission rather than being rolled back with acceptance. A failed security write, origin loss, restored browser profile or manipulated device clock is not trusted time. Same-origin storage does not defend compromised trusted composition. Frozen-checkpoint export has distinct read-only authorization; normal receipts, writes and publication do not become accessible through it.

Production and Mobile reuse ball and latest-undo transition helpers. Mobile restricts supplied effects to the computed transition, validates dismissal and roster facts, replays latest edits and supports reasoned state-only deciding-toss correction. Cloud RPC, RLS and localStorage scoring remain unchanged.

## Original Phase 5 requirements

| Requirement | Correction evidence and remaining gate |
| --- | --- |
| Raw entities, no-network commit, versioned schema | Tournament, teams, groups, matches, delivery history, playoff records, presentation and local assets persist. Scheduling edit/delete, scoring, presentation and zero-work playoff sync are implemented. Seed checks cover IDs, relationships, rosters and score state. Owner-authenticated raw reads exist; scorer-only snapshot, fixture context and full public reads remain open. |
| Authority, revisions, receipts, audit and outbox | One acceptance transaction; tournament-scoped operation IDs and historical fixture-owner evidence. Private feed and publication remain separately fenced. Durable cloud acknowledgement and live transfer are not implemented. |
| Native transaction abort, quota, concurrent queues, restart | Native scenarios cover scoring, delivery, match revision, pending deletion, fixture ownership evidence, multi-connection queue writers, version upgrades and recovery in a second Chrome process on the same disposable profile. Native quota is separately tested against a quota-limited browser bucket; see transcript for the actual result. Simulated post-commit acknowledgement loss is **not** a browser crash. |
| Backup, integrity and restore | Deterministic frozen checkpoint with SHA-256, audit/outbox/revision checks, draft markers and asset checksums. Trusted restore into an initialized same-installation destination without that tournament uses atomic inserts, never replaces state, and stays frozen. Completely lost-installation bootstrapping, credential recovery and release-grade encrypted portable backup are not implemented. |
| Legacy queue migration safety | Trusted host supplies reconciled acknowledgements and original draft. Verify source key, installed actor, match and ownership; store original bytes, checksum and acknowledgement markers. Conflicting imports fail without replacing data. This quarantines drafts; it does not convert them to Mobile authority, delete localStorage, or perform cloud-side reconciliation and fencing. |
| Rollback | Before activation leave production on Supabase. After local writes, freeze, retain the origin/profile and compatible reader, and export and verify before reconciling authority. No database deletion, silent reset, incompatible schema downgrade or second writer. |

### Remaining phase boundaries

- **Phase 6:** opt-in Mobile workflow and UI. Signed offline creation, configuration, team/group management, manual/generated fixtures, scorer assignment, writing playoff progression and award publication still need functional local paths for that workflow; they are not counted as delivered. Scorer-only and fixture-context reads are still repository gaps, not merely UI work.
- **Phase 10:** network ingestion, durable receiver acknowledgements/pruning, cross-host fencing and cooperative transfer. A local import or outbox row is not authority to publish or resume as a second writer.
- **Phase 13:** portable encryption, independent backup destination, key recovery, signed release and clean-host rehearsal. Those later concerns do not replace the original Phase 5 requirement for verified local recovery.
- Production-equivalent parity is not certified for all historical corrections and innings boundaries. Large-tournament latency and other browsers are not established. The remaining Phase 5 gates above must be reviewed before approval.

### Dependency reproducibility

The unchanged manifest/Bun lock specify Lovable wrapper `2.27.1`, while the npm lock and existing installed build toolchain use `2.26.5`. Clean unmodified `npm ci` rejects this pre-existing disagreement. A scratch-only manifest aligning that entry with the existing npm lock passed the dry run and a clean npm CI install with lifecycle scripts disabled under Node 26.13/npm 11.20. The first download timed out; a cache-backed retry installed 807 packages. Vitest 4.1.12 and Vite 8.1.5 launched from that scratch install. This does not fix or prove a clean install of the published manifest. No tracked dependency was upgraded, removed or migrated. The dev-only `fake-indexeddb@6.2.9` registry bytes matched both lock digests and the manually installed files during independent review. Resolve the wrapper/lock mismatch separately.

## Validation and self-review

Final sequential evidence, including native browser transcript and per-command exit codes, is under `tmp/phase5-remediation`. Stop for independent re-review; do not stage, deploy or start Phase 6 integration.

Sequential validation: 588 focused, 790 application, 24 isolated database and 10 native Chrome checks passed. TypeScript matched all seven baseline diagnostics exactly. The production build and PWA generator passed with 74 final precache entries. Git whitespace and staging checks passed.


## Final targeted remediation against d52aeb8

- Scoring authorization checks final lifecycle effects. Editing an abandoned match can correct its delivery facts but cannot reopen it; an operator pause is retained unless the correction changes the scoring phase itself. Undo does not bypass a terminal lifecycle fence.
- The same history validator runs after score decisions and during trusted provision/restore. It replays innings in sequence through the engine, checking continued batting after dismissal, eligible player continuity, supported last-man and retirement behavior, innings cutoffs, current selections and toss/result consistency. It does not invent intervening scorer choices or rewrite retained balls. Irreconcilable edits return an actionable history-conflict. Latest-ball corrections calculate the tie outcome **after** clearing the deciding toss, so an unchanged tie correctly returns to the deciding-toss phase.
- The owner checkpoint continues to exclude other actors' drafts. An actor can separately export and restore their own draft supplement with a signed recoverActorDrafts grant on the frozen authority. Installation, subject, frozen authority and exact cutoff must match; original command hashes and queue order are preserved. Restore is insert-only and never changes authority, receipts or publication state. Collect a supplement from each actor whose drafts need recovery; the owner cannot aggregate them by reading other actors' queues. Keep these unencrypted supplements private; Phase 13 remains responsible for encrypted portable backups and key recovery.
- The previous Lovable manifest/lock mismatch is unchanged and remains separate. Scorer-specific snapshot reads remain mandatory before delegated scoring can be enabled. Fixture-context integration stays in Phase 6, and live cloud authority reconciliation/activation stays in Phase 10. None of these deferrals narrows the end goal: a full-featured offline tournament on one activated phone.

Stop for final independent targeted re-review. Do not activate Mobile mode or change production Supabase authority.

Final validation: 249 focused, 797 application, 24 isolated database and 11 native Chrome checks passed. The 814-test application/database baseline is preserved with seven added tests. TypeScript matched all seven baseline diagnostics. Production build and PWA generation passed with 74 final precache entries. Git whitespace and scope checks passed. Final transcripts are under tmp/phase5-final-targeted; the earlier native evidence remains under tmp/phase5-remediation.
