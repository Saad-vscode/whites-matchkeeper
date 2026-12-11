import { base64url, type Claims } from "../lib/authorization/capability";
import type { Delivery } from "../lib/cricket/engine";
import { canonical } from "../lib/protocol/canonical";
import type { AuthorityState, Command } from "../lib/protocol/protocol";
import type { MobileSeed } from "../lib/mobile/records";
import { match, tournament } from "./protocol-fixtures";
import { uid } from "./protocol-ids";

export const mobileAuthority: AuthorityState = {
  tournamentId: uid(1),
  authority: { hostId: uid(2), epoch: 1, mode: "mobile" },
  status: "active",
  sequence: 0,
  revision: 0,
};
export const mobileOwner = uid(4);
export const installation = uid(2);
export const matchCreator = uid(22);
export const fixtureId = uid(20);
export const scoreMatchId = uid(10);
export const mobileSeed: MobileSeed = {
  authority: mobileAuthority,
  tournament: { ...tournament, name: "Coastal Cup" },
  policy: {
    generation: 0,
    activeActors: [mobileOwner, matchCreator],
    offlineActors: [mobileOwner, matchCreator],
    scorers: {},
    maintenance: false,
    features: { branding: true, fixtures: true, awards: true, honours: true, tv: true },
  },
  teams: [
    {
      id: uid(11),
      tournament_id: uid(1),
      name: "A",
      players: ["Asha", "Anu"],
      color: "red",
      short_name: null,
      logo_url: null,
      captain: "Asha",
      vice_captain: null,
      created_at: "2026-01-01",
    },
    {
      id: uid(12),
      tournament_id: uid(1),
      name: "B",
      players: ["Binu", "Banu"],
      color: "blue",
      short_name: null,
      logo_url: null,
      captain: "Binu",
      vice_captain: null,
      created_at: "2026-01-01",
    },
  ],
  groups: [
    {
      id: uid(13),
      tournament_id: uid(1),
      name: "Group A",
      team_ids: [uid(11), uid(12)],
      created_at: "2026-01-01",
    },
  ],
  matches: [
    {
      ...match,
      name: "Coastal Cup opener",
      status: "live",
      toss_winner: "A",
      toss_decision: "bat",
      team_a_players: ["Asha", "Anu"],
      team_b_players: ["Binu", "Banu"],
      live: { innings: 1, striker: "Asha", nonStriker: "Anu", bowler: "Binu" },
    },
    { ...match, id: fixtureId, created_by: matchCreator, name: "Upcoming fixture" },
    {
      ...match, id: uid(21), name: "Final", status: "completed", rules: { playoffNode: "final" },
      live: { innings: 2 }, overs: 1, balls_per_over: 1, toss_winner: "A", toss_decision: "bat",
      team_a_players: ["Asha", "Anu"], team_b_players: ["Binu", "Banu"],
    },
  ],
  deliveries: [
    {
      id: uid(150),
      match_id: scoreMatchId,
      innings: 1,
      seq: 1,
      striker: "Asha",
      non_striker: "Anu",
      bowler: "Binu",
      runs_bat: 4,
      extra_type: "none",
      extras: 0,
      wicket: null,
    },
    {
      id: uid(152), match_id: uid(21), innings: 1, seq: 1, striker: "Asha", non_striker: "Anu",
      bowler: "Binu", runs_bat: 0, extras: 0, extra_type: "none", wicket: null,
    },
    {
      id: uid(153), match_id: uid(21), innings: 2, seq: 1, striker: "Binu", non_striker: "Banu",
      bowler: "Asha", runs_bat: 1, extras: 0, extra_type: "none", wicket: null,
    },
  ],
  playoff: null,
};
export const presentation = (
  part: Partial<Command<"setTournamentPresentation">> = {},
): Command<"setTournamentPresentation"> => ({
  protocolVersion: 1,
  domainVersion: 1,
  operation: "setTournamentPresentation",
  operationId: uid(3),
  tournamentId: uid(1),
  actorSubject: mobileOwner,
  installationId: installation,
  capabilityId: uid(5),
  authority: mobileAuthority.authority,
  expected: { tournament: 0, matches: {} },
  arguments: [uid(1), true, 8],
  ...part,
});
export const ball: Delivery = {
  id: uid(151),
  innings: 1,
  seq: 2,
  striker: "Asha",
  non_striker: "Anu",
  bowler: "Binu",
  runs_bat: 4,
  extra_type: "none",
  extras: 0,
  wicket: null,
};
export const scoreCommand = (
  opId = uid(30),
  tournamentRevision = 0,
  matchRevision = 0,
): Command<"applyScoreOperation"> => ({
  ...presentation(),
  operation: "applyScoreOperation",
  operationId: opId,
  expected: { tournament: tournamentRevision, matches: { [scoreMatchId]: matchRevision } },
  arguments: [
    scoreMatchId,
    matchRevision,
    { id: opId, kind: "ball", delivery: ball, patch: {}, reason: "" },
  ],
});

export async function testSigner() {
  const key = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, [
    "verify",
    "sign",
  ]);
  const keys = [{ kid: "test-key", issuer: "test-issuer", key: key.publicKey }];
  const encode = (value: unknown) => base64url(new TextEncoder().encode(canonical(value)));
  const header = encode({ alg: "ES256", typ: "crease-capability+jwt", kid: "test-key" });
  return {
    keys,
    async sign(command: Command, overrides: Partial<Claims> = {}) {
      const claims: Claims = {
        version: 1,
        policyVersion: 1,
        iss: "test-issuer",
        aud: "crease-local",
        jti: command.capabilityId,
        sub: command.actorSubject,
        installationId: command.installationId,
        tournamentId: command.tournamentId,
        authority: command.authority,
        matches: null,
        permissions: [
          "setTournamentPresentation",
          "score:ball",
          "score:undo",
          "score:edit",
          "score:state",
          "deleteScheduledFixture",
          "editScheduledFixture",
          "syncPlayoffs",
          "createTeam",
          "readPrivateChanges",
          "publishOutbox",
        ],
        entitlement: { local: true, cloudPublishUntil: 400 },
        iat: 0,
        nbf: 0,
        exp: 500,
        ...overrides,
      };
      const payload = header + "." + encode(claims);
      const signature = await crypto.subtle.sign(
        { name: "ECDSA", hash: "SHA-256" },
        key.privateKey,
        new TextEncoder().encode(payload),
      );
      return payload + "." + base64url(new Uint8Array(signature));
    },
  };
}
