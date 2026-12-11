# Phase 4 authorization foundations

Status: completed foundation at the approved `d52aeb8` checkpoint, **not production activation**.
Based on approved Phase 3 checkpoint `366893d`. Exactly two customer editions remain:
Mobile PWA / IndexedDB and Desktop & TV / local PostgreSQL. Both use the same
[policy](../src/lib/authorization/policy.ts) and [verifier](../src/lib/authorization/capability.ts).
No production consumer imports them. Supabase remains the unchanged cloud compatibility path.

## Existing permission inventory and local policy

The sources of truth inspected are migrations 0000–0023, particularly
[account controls](../drizzle/migrations/0015_platform_user_management.sql),
[tournament controls](../drizzle/migrations/0016_platform_tournament_management.sql),
[features](../drizzle/migrations/0017_individual_feature_controls.sql),
[global settings](../drizzle/migrations/0018_global_application_settings.sql),
[match controls](../drizzle/migrations/0019_independent_match_management.sql), and
[scoring RPC](../drizzle/migrations/0023_playoff_super_over.sql).

| Access | Existing backend rule | Local foundation |
|---|---|---|
| Account | Authenticated, not banned/deactivated | Trusted active-account fact plus valid delegation |
| Score ball/undo/edit/state | Match creator, assigned scorer, legacy admin; writable tournament/match | Creator or assigned scorer, separate explicit permission per kind |
| Manage tournament/teams/groups/playoffs | Tournament creator or legacy admin | Tournament creator plus explicit operation; no offline admin bypass |
| Assign scorer | Match owner/admin | Match creator only |
| Edit/delete scheduled fixture | Match owner or tournament owner | Same owner distinction; domain gate must check scheduled status and no deliveries |
| Publish award | can_score, completed, deliveries, revision, awards feature | Scorer/creator and awards; domain gate handles completion/history |
| Presentation | Tournament owner or scorer of a tournament match | Same; starting requires honours + TV; match-only credentials cannot change tournament presentation |
| Generated fixtures/context | Tournament owner + fixtures feature | Same, explicit permission |
| Branding | Feature required only when branding changes | Conservative: configuration operation requires branding until trusted before-image comparison is integrated |
| Platform administration | Platform owner/admin/user hierarchy; privileged RPCs and active-account checks | Always denied offline; platform role claims cannot elevate local rights |
| Private raw feed/publishing | Future authenticated synchronization, not public reads | Owner + explicit private permission, tournament-wide credential; publishing has independent expiry |
| Public reads | Visibility/deletion filters; public projections, not arbitrary private data | Separate public visibility predicate; never grants mutation/private access |

Feature facts are resolved for the proper backend subject: tournament owner for shared
features and actor for offline access. Existing feature global switches, account baselines
and overrides must be preserved by the trusted state loader. UI feature flags/localStorage
are never authority. Hidden is not the same as unwritable: disabled, archived and deleted
records block writes. All writes are conservatively blocked during known maintenance;
the cloud's active-match drain exception is not implemented locally yet. Creation limits,
roster limits, legal transitions, delivery ownership, status checks and authoritative context
freshness remain mandatory domain validation, not permissions inferred from signed IDs.

`PolicyFacts.argumentsAllowed` and `validatedCommand` are a **trusted host seam**:
the host must validate exact arguments against current records, and supply the canonical
command only after that succeeds. They are not caller inputs. Missing/mismatched approval
denies. Shared code additionally checks referenced team/group/match membership and rejects
protected scoring patches. A credential cannot replace domain validation or permit writing
computed cricket totals. A fake all-true facts provider defeats the trust boundary; adapters
must never expose this provider or accept facts over IPC/HTTP/from UI caches.

## Credential profile and trust boundaries

Compact JWS, ES256 (ECDSA P-256 with SHA-256), 64-byte JOSE signature, unpadded canonical
base64url. Protected header is exactly `alg`, `typ=crease-capability+jwt`, `kid`. Header and
payload must use the existing protocol canonical JSON profile; duplicate keys and alternate
encodings are rejected. Maximum compact credential length: 32 KiB. Only native WebCrypto
performs cryptography; no added dependency or handwritten signature math.

Claims include version/policy version 1, fixed audience, issuer, capability ID, actor UUID,
installation UUID, tournament UUID, optional restricted match list, explicit permissions,
local entitlement, independent cloud-publishing expiry, issue/not-before/expiry UTC integer
seconds, and host/mode/epoch authority binding. Unknown fields/permissions, unsupported
algorithms, wrong issuer/audience/key, malformed IDs and invalid time ordering fail closed.

The trusted composition configures public verification keys with issuer and key ID. A
credential cannot supply a JWK, key URL, algorithm or trust root. Duplicate key IDs and
private/non-P-256 verification keys are rejected. Signing exists **only in tests**, using
ephemeral generated keys. No activation service, production key, secret, issuer endpoint,
trust-store downloader or credential issuer is included. Key rotation/revocation must arrive
through a future authenticated host channel, never an unsigned credential-selected fetch.

Installation IDs are software identifiers, **not proof of possession or hardware-backed
security**. This foundation assumes a trusted, unlocked host supplies the installation and
actor context. Device-key binding, challenge replay protection, secure key storage, mobile
key persistence, desktop IPC session authentication and LAN pairing are release gates.
Do not expose this verifier as an internet/LAN bearer-token service before those are solved.

## Validity, renewal, revocation and recovery

- Validity is `nbf <= now < exp`. No local grace, automatic extension or network request on
  commit. Finite authorization and lifetime commercial entitlement are distinct: the local
  entitlement claim does not make an expired capability valid. Production duration and
  signed event-continuation policy are unresolved; preflight must ensure event coverage.
- No Supabase access token or online-session refresh is required to verify a still-valid
  local credential. A cloud outage is not revocation. Publishing expiry pauses publishing,
  not independently authorized local scoring or private recovery.
- Known capability/key revocations, inactive account, lost assignment, feature restriction,
  unwritable tournament and changed/frozen authority are rechecked after signature work and
  again at acceptance/recovery. No denied path deletes receipts, accepted history or queues.
- [Time observation](../src/lib/authorization/time.ts) returns a monotone high-water value.
  Hosts must persist it even after denial, serialize its updates, and reject clock rollback.
  Loss/restoration of time state requires trusted reactivation. A future verified time
  repair may resolve a mistaken forward jump; the library offers no unsigned reset.
  Software clocks and backup snapshots cannot resist a user controlling their device.
- A disconnected device cannot learn a new revocation or key compromise. Enforcement is
  limited to known restrictions and finite credential expiry. Immediate remote revocation
  while disconnected is not promised. Signed/authenticated revocation delivery, monotone
  revocation generation and anti-rollback persistence are future integration requirements.
- Renewal must be signed by the trusted issuer. Retaining the capability ID and identical
  command allows receipt recovery after expiry; a new capability ID changes the Phase 3
  command hash and must not be silently substituted into an uncertain operation. Revoked
  IDs remain revoked even with extended expiry. Exceptional restricted-backlog recovery
  and cloud quarantine policy need explicit design; no bypass is supplied here.
- Authority changes invalidate old evidence. A newly signed grant and verified transfer
  are required; no offline takeover. Creation delegation and standalone matches remain
  explicitly gated, including their initialization/ID/authority reconciliation.

## Protocol integration and adapter obligations

Evidence lives in an instance-owned WeakMap and is bound to the canonical complete command:
arguments, expected revisions, operation ID, actor, installation, tournament, capability and
authority. Forged objects, JSON copies and foreign verifier/preparation handles fail.
Signature verification occurs before preparation; synchronous revalidation uses current
trusted state inside acceptance, without awaiting crypto/network in a transaction.

[Authorized reference composition](../src/test/authorized-reference.ts) wraps the Phase 3
reference host. Recovery revalidates after asynchronous command hashing, at the synchronous
receipt lookup/disclosure boundary. A duplicate submission goes through the same receipt
authorization inside acceptance, before reporting an exact match or an ID conflict. Both
paths require a valid, currently authorized actor and credential, matching installation,
scope and active authority, and the exact stored payload hash to disclose a result.

Receipt access checks current account, ownership/scorer role, feature and authority facts,
but does not rerun historical domain preconditions or require the old read-set to exist.
For example, an authorized tournament owner can recover a deletion receipt after the team
or group disappears. Recovery by a match creator who is not the tournament owner requires
trusted retained match ownership for a deleted fixture. That fact is checked against
tournament scope, is never taken from the request, and is not used if a live record with the
same ID exists. Missing ownership facts fail closed for that match-creator path.

Recovery-only evidence is rejected by the mutation gate. A submitted retry only takes the
receipt branch when a receipt already exists; a missing receipt can never bypass current
membership, exact domain validation or revisions on the mutation path. A recovery request
with no receipt returns no result and does not execute the command. Neither receipt path
adds an event, touches the outbox or changes revisions.

The reference demonstrates lost-response recovery, exact retries and denial without artifacts.
It does not implement persistence,
database isolation, real process crashes, authenticated device sessions or domain reducers.
The Phase 2 opaque types remain contracts, not interchangeable runtime evidence. Do not cast
this handle into another composition's Phase 2 handle to bypass its runtime verification.

Future adapters must atomically load policy, membership, revisions, authority and revocation
state; validate exact domain arguments; revalidate evidence; then accept state/receipt/event/
outbox in one transaction. Adapters that support deleted-fixture recovery by the match
creator must retain authoritative ownership information atomically with acceptance; this
requires no production storage change in Phase 4. Recovery must read and authorize against
one trusted snapshot, rechecking after asynchronous work and before disclosure. Private reads,
subscriptions and publishing must revalidate each batch/callback. Do not let a callback
change between validation and acceptance, serialize evidence, or trust command-supplied
contexts as stored facts. Existing reference conformance still applies to both editions.

## Security self-review and rollback

Reviewed trust-root injection, algorithm confusion, exact binding, cross-scope references,
protected patch escalation, time/revocation races, expiry, receipt privacy, detached evidence,
platform/public/private separation and cloud-entitlement isolation. Adversarial tests use
controlled credentials only. Independent review is still required; these are foundations,
not production-security certification.

No auth/UI/RLS/RPC/migration/dependency/deployment changes. Rollback is removal of the new
authorization modules and test-only composition and reversal of the roadmap note. Keep
activation disabled; never fall back to permissive unsigned authorization. There is no
local persisted schema or credential store to migrate/delete. Independent Supabase ownership
without Lovable runtime remains a future cloud-integration objective; existing OAuth paths
are intentionally unchanged. The separate [Phase 5 adapter](./PHASE_5_INDEXEDDB.md)
adds persistent state without activating this verifier in the production app.
