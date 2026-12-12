import { createRoot } from "react-dom/client";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { MobileEdition } from "@/components/cricket/mobile-edition";
import { MobileApplication, type MobileTournament } from "@/lib/mobile/application";
import { openMobileRepository } from "@/lib/mobile/repository";
import { generateFixtures } from "@/lib/cricket/fixture-generator";
import { battingSide, derive, getLive } from "@/lib/cricket/match-derivation";
import { qualificationGroups, makeDraw, resolveDraw } from "@/lib/cricket/playoffs";
import { tournamentSummary } from "@/lib/cricket/tournament-summary";
import type { Delivery } from "@/lib/cricket/engine";
import type { ScoreOperation } from "@/lib/cricket/scoring-types";
import type { Command } from "@/lib/protocol/protocol";
import type { TournamentConfiguration } from "@/lib/cricket/tournament-write-contracts";
import { installation, mobileOwner, presentation, testSigner } from "./mobile-fixtures";
import { pinMobileWorker, registerOfflineWorker } from "@/lib/pwa";
import "@/styles.css";

// Warm the generated shell before enrolling test keys, so the original
// signer remains in memory for the legacy compatibility checks.
await registerOfflineWorker(true);
await navigator.serviceWorker.ready;
if (!navigator.serviceWorker.controller) {
  Object.assign(window, { phase6ShellReady: true });
  await new Promise<void>(() => undefined);
}

const marker = "crease-phase-6-browser-test";
const store = "crease-phase-6-browser-test";
const clock = { now: localStorage.getItem(marker) ? 101 : 100 };
const config: TournamentConfiguration = {
  name: "Offline Coastal Cup",
  short_name: "OCC",
  primary_color: "#1f4d3a",
  accent_color: "#c8a24a",
  logo_url: null,
  overs: 1,
  balls_per_over: 1,
  players_per_team: 2,
  rules: {},
  points_win: 2,
  points_tie: 1,
  points_loss: 0,
  competition_format: "league",
};
const requests: string[] = [];
const originalFetch = window.fetch;
window.fetch = (input, init) => {
  requests.push(String(input instanceof Request ? input.url : input));
  return originalFetch(input, init);
};
const check: (ok: unknown, message: string) => asserts ok = (ok, message) => {
  if (!ok) throw new Error(message);
};
async function rejects(operation: Promise<unknown>, description: string) {
  try {
    await operation;
  } catch {
    return;
  }
  throw new Error("Unexpected success: " + description);
}
function button(label: string) {
  return [...document.querySelectorAll<HTMLElement>("button, a")].find(
    (b) => b.textContent?.trim() === label,
  );
}
async function waitFor(condition: () => unknown, description: string) {
  const end = Date.now() + 8000;
  while (!condition() && Date.now() < end) await new Promise((resolve) => setTimeout(resolve, 25));
  check(condition(), description + " | " + document.body.innerText.slice(0, 1400));
}

type Profile = { entry: MobileTournament; jwk: JsonWebKey; kid: string; issuer: string };
let signer: Awaited<ReturnType<typeof testSigner>> | undefined;
const saved = localStorage.getItem(marker);
let profile: Profile;
if (saved) profile = JSON.parse(saved) as Profile;
else {
  signer = await testSigner();
  const { key, kid, issuer } = signer.keys[0]!;
  const id = crypto.randomUUID();
  const authority = { hostId: installation, epoch: 1, mode: "mobile" as const };
  const base = presentation({ tournamentId: id, authority, arguments: [id, false, 8] });
  const credential = async (permissions: string[]) => {
    const capabilityId = crypto.randomUUID();
    return { capabilityId, token: await signer!.sign({ ...base, capabilityId }, { permissions }) };
  };
  const entry = {
    id,
    authority,
    creation: await credential(["createTournament"]),
    creationFeatures: { branding: true },
    management: await credential([
      "readPrivateChanges",
      "loadFixtureContext",
      "createTeam",
      "updateTeam",
      "deleteTeam",
      "createGroup",
      "updateGroup",
      "deleteGroup",
      "updateTournamentConfiguration",
      "createManualFixture",
      "editScheduledFixture",
      "deleteScheduledFixture",
      "assignFixtureScorer",
      "saveGeneratedFixtures",
      "savePlayoffDraw",
      "decidePlayoffTie",
      "syncPlayoffs",
      "recoverActorDrafts",
    ]),
    scoring: await credential([
      "readScoreSnapshot",
      "score:ball",
      "score:state",
      "score:undo",
      "score:edit",
      "publishMatchAward",
    ]),
  };
  profile = { entry, kid, issuer, jwk: await crypto.subtle.exportKey("jwk", key) };
  localStorage.setItem(marker, JSON.stringify(profile));
}
const key = await crypto.subtle.importKey(
  "jwk",
  profile.jwk,
  { name: "ECDSA", namedCurve: "P-256" },
  false,
  ["verify"],
);
const keys = [{ key, kid: profile.kid, issuer: profile.issuer }];
const open = (actor = mobileOwner) =>
  openMobileRepository({
    name: store,
    installationId: installation,
    actor,
    keys,
    now: () => clock.now,
  });
const host = await open();
const app = new MobileApplication(host.repository, mobileOwner, installation, profile.entry);
const features = { branding: true, fixtures: true, awards: true, honours: true, tv: true };
const initialPolicy = {
  generation: 0,
  activeActors: [mobileOwner],
  offlineActors: [mobileOwner],
  scorers: {},
  maintenance: false,
  features,
  limits: { teams: 8, matches: 24, players: 12 },
};
let delegatedActor: string | undefined;
let delegatedMatch: string | undefined;
if (!saved)
  await host.administration.enrollCreationSlot({
    tournamentId: app.id,
    actor: mobileOwner,
    capabilityId: profile.entry.creation!.capabilityId,
    policy: initialPolicy,
  });

const route = createRootRoute({ component: () => <MobileEdition test tournaments={[app]} /> });
const router = createRouter({ routeTree: route, history: createMemoryHistory() });
createRoot(document.getElementById("app")!).render(<RouterProvider router={router} />);

const current = () => app.readManagement();
async function waitForFixtures(count: number) {
  const end = Date.now() + 8000;
  while (Date.now() < end) {
    const result = await current();
    if (result.context.matches.length === count && !(await app.readIntent())) return result.context;
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
  throw new Error(
    "Shared playoff progression did not create " +
      count +
      " fixtures: " +
      document.body.innerText.slice(0, 1600),
  );
}
async function apply(id: string, draft: Omit<ScoreOperation, "id">) {
  const { snapshot, authority } = await app.readScore(id);
  const op = { ...draft, id: crypto.randomUUID() };
  return app.score(
    "applyScoreOperation",
    [id, snapshot.match.score_revision, op],
    authority.revision,
    snapshot.match,
    op.id,
  );
}
const state = (id: string, patch: ScoreOperation["patch"]) =>
  apply(id, { kind: "state", patch, reason: "", delivery: null });
async function select(id: string, innings: 1 | 2 | 3 | 4) {
  const {
    snapshot: { match },
  } = await app.readScore(id);
  const side = battingSide(match, innings);
  const bat = side === "A" ? match.team_a_players : match.team_b_players;
  const bowl = side === "A" ? match.team_b_players : match.team_a_players;
  await state(id, {
    status: "live",
    live: { innings, striker: bat[0]!, nonStriker: bat[1]!, bowler: bowl[0]! },
  });
}
async function ball(id: string, runs: number) {
  const {
    snapshot: { match, deliveries },
  } = await app.readScore(id);
  const live = getLive(match);
  const innings = derive(match, deliveries).innings;
  const delivery: Delivery = {
    id: crypto.randomUUID(),
    innings,
    seq: (deliveries.filter((d) => d.innings === innings).at(-1)?.seq ?? 0) + 1,
    striker: live.striker!,
    non_striker: live.nonStriker ?? "",
    bowler: live.bowler!,
    runs_bat: runs,
    extras: 0,
    extra_type: "none",
    wicket: null,
  };
  return apply(id, { kind: "ball", delivery, patch: {}, reason: "" });
}

async function play(id: string, first: number, second: number) {
  await state(id, { toss_winner: "A", toss_decision: "bat", live: { innings: 1 } });
  await select(id, 1);
  await ball(id, first);
  await select(id, 2);
  return ball(id, second);
}

async function setup() {
  const wrong = new MobileApplication(host.repository, mobileOwner, installation, {
    ...profile.entry,
    creation: profile.entry.management!,
  });
  await rejects(wrong.create(config), "management credential cannot create");
  check((await app.localPresence()) === null, "Denied creation left a tournament");
  await waitFor(
    () => button("New tournament slot"),
    "Offline edition did not expose the activated slot",
  );
  button("New tournament slot")!.click();
  await waitFor(() => button("Create tournament on this phone"), "Missing creation action");
  button("Create tournament on this phone")!.click();
  await waitFor(
    () =>
      document.querySelector<HTMLInputElement>("input[placeholder='e.g. Colombo Premier League']"),
    "Missing shared tournament form",
  );
  const name = document.querySelector<HTMLInputElement>(
    "input[placeholder='e.g. Colombo Premier League']",
  )!;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
    name,
    config.name,
  );
  name.dispatchEvent(new Event("input", { bubbles: true }));
  name.form!.requestSubmit();
  await waitFor(
    () => document.querySelector("h2")?.textContent === config.name,
    "Creation did not render the tournament",
  );
  const ctx = await current();
  await app.manage("updateTournamentConfiguration", [app.id, config], ctx.revision);
  const teamIds: string[] = [];
  for (const name of ["Waves", "Rovers", "Sharks", "Kings"]) {
    const captain = name + " Captain",
      deputy = name + " Deputy";
    teamIds.push(
      (
        await app.manage(
          "createTeam",
          [
            {
              tournament_id: app.id,
              name,
              short_name: null,
              color: "#1f4d3a",
              logo_url: null,
              players: [captain, deputy],
              captain,
              vice_captain: deputy,
            },
          ],
          (await current()).revision,
        )
      ).id,
    );
  }
  for (const [name, ids] of [
    ["Group A", teamIds.slice(0, 2)],
    ["Group B", teamIds.slice(2)],
  ] as const) {
    const group = await app.manage(
      "createGroup",
      [{ tournament_id: app.id, name, team_ids: ids }],
      (await current()).revision,
    );
    const context = await app.loadFixtureContext(app.id, group);
    const preview = generateFixtures(context, "round_robin", 1);
    const requestId = crypto.randomUUID();
    await app.manage(
      "saveGeneratedFixtures",
      [context, "round_robin", preview.target, preview.pairs, requestId],
      Number(context.token),
      undefined,
      requestId,
    );
  }
  const { context, revision } = await current();
  const [home, away] = context.teams;
  const manual = await app.manage(
    "createManualFixture",
    [
      {
        created_by: mobileOwner,
        tournament_id: app.id,
        team_a_id: home!.id,
        team_b_id: away!.id,
        name: "OCC",
        team_a: home!.name,
        team_b: away!.name,
        team_a_players: home!.players,
        team_b_players: away!.players,
        overs: 1,
        balls_per_over: 1,
        players_per_team: 2,
        rules: { tournamentStage: { kind: "other", title: "Match" } },
        match_date: null,
        scheduled_time: null,
        venue: null,
      },
    ],
    revision,
  );
  const withManual = await current();
  const manualMatch = withManual.context.matches.find((row) => row.id === manual.id);
  check(manualMatch, "Manual fixture not stored");
  await app.manage("deleteScheduledFixture", [manualMatch.id], withManual.revision, manualMatch);
  const first = (await current()).context.matches[0]!;
  delegatedActor = crypto.randomUUID();
  await host.administration.replacePolicy(app.id, {
    ...initialPolicy,
    generation: 1,
    activeActors: [mobileOwner, delegatedActor],
    offlineActors: [mobileOwner, delegatedActor],
    scorerDirectory: { "scorer@example.test": delegatedActor },
  });
  await app.assignScorer(first.id, " Scorer@Example.Test ");
  delegatedMatch = first.id;
  await rejects(app.create(config), "creation slot cannot be reused for another operation");
  await app.manage(
    "editScheduledFixture",
    [
      first.id,
      first.score_revision,
      {
        venue: "Coastal Oval",
        match_date: "2026-12-12",
        scheduled_time: "09:00",
      },
    ],
    (await current()).revision,
    first,
  );
  check((await current()).context.matches.length === 2, "Expected two scheduled group fixtures");
  return "Created in shared form; configured four teams and two groups; generated and scheduled two group fixtures.";
}

function openMatchesTab() {
  const tab = [...document.querySelectorAll<HTMLElement>("[role=tab]")].find(
    (element) => element.textContent === "matches",
  );
  tab?.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }));
}

async function offline() {
  check(!navigator.onLine, "Chrome was not disconnected");
  const games = (await current()).context.matches;
  const first = games[0]!;
  openMatchesTab();
  const start = () =>
    [...document.querySelectorAll<HTMLAnchorElement>('a[href="#match-' + first.id + '"]')].find(
      (link) => link.textContent?.trim() === "Start match",
    );
  await waitFor(() => start(), "Scheduled match not rendered in local workspace");
  start()!.click();
  await waitFor(() => button("Confirm toss"), "Toss setup did not open while offline");
  button(first.team_a)!.click();
  button("Bat")!.click();
  await waitFor(() => button("Confirm toss")?.matches(":enabled"), "Toss selection not ready");
  button("Confirm toss")!.click();
  await waitFor(() => button("Select batsmen"), "Initial batting selection not rendered");
  button("Select batsmen")!.click();
  await waitFor(() => button(first.team_a_players[0]!), "Registered roster unavailable");
  button(first.team_a_players[0]!)!.click();
  button(first.team_a_players[1]!)!.click();
  await waitFor(() => button("Confirm batsmen")?.matches(":enabled"), "Lineup selection not ready");
  button("Confirm batsmen")!.click();
  await waitFor(
    () => button("Select bowler")?.matches(":enabled"),
    "Bowler picker unavailable",
  );
  button("Select bowler")!.click();
  await waitFor(() => button(first.team_b_players[0]!), "Bowling roster unavailable");
  button(first.team_b_players[0]!)!.click();
  await waitFor(() => button("Continue")?.matches(":enabled"), "Lineup not ready");
  button("Continue")!.click();
  await waitFor(() => button("2")?.matches(":enabled"), "Offline run controls not rendered");
  button("2")!.click();
  await waitFor(
    () => document.body.innerText.toLowerCase().includes("second innings"),
    "The match did not record the first innings",
  );
  const recorded = (await app.readScore(first.id)).snapshot;
  check(
    recorded.deliveries.length === 1 && recorded.deliveries[0]?.runs_bat === 2,
    "The score button did not save the legal ball",
  );
  await apply(first.id, {
    kind: "undo",
    delivery: recorded.deliveries[0]!,
    patch: {},
    reason: "Undo mistaken tap",
  });
  check(
    (await app.readScore(first.id)).snapshot.deliveries.length === 0,
    "Undo did not remove the exact last ball",
  );
  await ball(first.id, 2);
  await select(first.id, 2);
  await ball(first.id, 3);
  button("← Matches")!.click();
  await play(games[1]!.id, 2, 1);
  const firstId = games[0]!.id;
  const original = (await app.readScore(firstId)).snapshot.deliveries[0]!;
  await rejects(
    apply(firstId, {
      kind: "edit",
      patch: {},
      delivery: { ...original, runs_bat: 0, extra_type: "wide", extras: 1 },
      reason: "Invalid historical cutoff",
    }),
    "historical conflict",
  );
  const pending = await app.readIntent();
  check(
    pending?.operation === "applyScoreOperation" && (await app.discard(pending)),
    "Rejected correction draft was not retained",
  );
  await apply(firstId, {
    kind: "edit",
    patch: {},
    delivery: { ...original, runs_bat: 1 },
    reason: "Corrected scorer entry",
  });
  let ctx = (await current()).context;
  const ranked = qualificationGroups(ctx);
  check(
    ranked.length === 2 && ranked.every((g) => g.rows.some((r) => r.won > 0)),
    "Group standings missing wins",
  );
  const seeds = [
    ranked[0]!.rows[0]!.teamId,
    ranked[1]!.rows[0]!.teamId,
    ranked[0]!.rows[1]!.teamId,
    ranked[1]!.rows[1]!.teamId,
  ];
  await app.manage(
    "savePlayoffDraw",
    [app.id, makeDraw(seeds, "single"), true, ctx.token],
    Number(ctx.token),
  );
  const playoffs = await waitForFixtures(4);
  const semis = playoffs.matches.filter((m) =>
    playoffs.playoff!.draw.nodes.some(
      (node) =>
        node.round === 1 &&
        typeof m.rules === "object" &&
        m.rules &&
        !Array.isArray(m.rules) &&
        m.rules["playoffNode"] === node.id,
    ),
  );
  check(semis.length === 2, "Semi-finals not generated");
  for (const match of semis) await play(match.id, 1, 2);
  ctx = await waitForFixtures(5);
  const final = resolveDraw(ctx.playoff!.draw, ctx.matches, ctx.deliveries).at(-1)?.match;
  check(final, "Final did not advance");
  const tied = await play(final.id, 1, 1);
  check(
    derive(tied.match, tied.deliveries).needsSuperOver,
    "Regulation tie did not require a Super Over",
  );
  await state(final.id, {
    live: { innings: 3 },
    status: "innings_break",
    tie_break_toss_winner: null,
  });
  await select(final.id, 3);
  for (let n = 0; n < 6; n++) await ball(final.id, 0);
  await select(final.id, 4);
  const finished = await ball(final.id, 1);
  check(finished.match.status === "completed", "Super Over did not complete the final");
  const scored = await app.readScore(final.id);
  await app.score(
    "publishMatchAward",
    [final.id, scored.snapshot.match.score_revision],
    scored.authority.revision,
    scored.snapshot.match,
  );
  check((await app.readScore(final.id)).award, "Award not saved");
  const result = (await current()).context;
  const champion = resolveDraw(result.playoff!.draw, result.matches, result.deliveries).at(
    -1,
  )?.winner;
  check(
    champion &&
      tournamentSummary(result.matches, result.deliveries, result.teams).players.length > 0,
    "Final standings or statistics missing",
  );
  await waitFor(
    () => [...document.querySelectorAll("[role=tab]")].some((tab) => tab.textContent === "matches"),
    "Missing shared match tab",
  );
  openMatchesTab();
  await waitFor(() => button("Scoring controls"), "Shared offline score entry was not rendered");
  button("Scoring controls")!.click();
  await waitFor(
    () => button("Scorecard"),
    "Existing scorer did not load from IndexedDB while disconnected",
  );
  button("Scorecard")!.click();
  await waitFor(
    () => [...document.querySelectorAll("th")].some((th) => th.textContent === "Batter"),
    "Scorecard did not render",
  );
  check(requests.length === 0, "Unexpected fetches: " + requests.join(", "));
  return "Disconnected Chrome: undo, rejected/corrected history, standings, two semifinals, final Super Over, award, shared scorer and scorecard.";
}

async function boundaries() {
  check(signer, "Test issuer not available");
  const ctx = (await current()).context;
  const only = ctx.matches.find(match => match.id === delegatedMatch);
  const other = ctx.matches.find(match => match.id !== delegatedMatch);
  check(only && other, "Missing fixtures");
  const actor = delegatedActor;
  check(actor, "No independently enrolled scorer was assigned before disconnecting");
  const delegated = await open(actor);
  try {
    const token = await signer.sign(
      presentation({
        tournamentId: app.id,
        actorSubject: actor,
        authority: profile.entry.authority,
      }),
      { matches: [only.id], permissions: ["readScoreSnapshot", "score:state"], exp: 101 },
    );
    const view = await delegated.repository.readScoreSnapshot(app.id, only.id, token);
    check(
      view.snapshot.match.id === only.id &&
        view.snapshot.deliveries.length > 0 &&
        !("records" in view),
      "Scorer snapshot leaked or omitted data",
    );
    await rejects(
      delegated.repository.readScoreSnapshot(app.id, other.id, token),
      "cross-match delegated read",
    );
    await rejects(delegated.repository.readTournament(app.id, token), "delegated management read");
    clock.now = 101;
    await rejects(
      delegated.repository.readScoreSnapshot(app.id, only.id, token),
      "expired snapshot",
    );
    const incompatible = presentation({
      tournamentId: app.id,
      authority: profile.entry.authority,
      arguments: [app.id, false, 8],
    });
    const denied = await delegated.repository.commit(
      await delegated.repository.prepare(incompatible, token),
    );
    check(
      denied.status === "rejected" && denied.code === "denied",
      "Unauthorized write was not denied",
    );
  } finally {
    delegated.repository.close();
  }
  const spectator = await host.repository.readSpectator(app.id);
  check(
    spectator &&
      !Object.keys(spectator).some((k) =>
        ["events", "pending", "outbox", "receipts", "recovery"].includes(k),
      ),
    "Spectator received private records",
  );
  const peer = await open();
  try {
    const peerApp = new MobileApplication(
      peer.repository,
      mobileOwner,
      installation,
      profile.entry,
    );
    const revision = (await current()).revision;
    const results = await Promise.allSettled([
      app.manage(
        "updateTournamentConfiguration",
        [app.id, { ...config, location: "West grounds" }],
        revision,
      ),
      peerApp.manage(
        "updateTournamentConfiguration",
        [app.id, { ...config, location: "East grounds" }],
        revision,
      ),
    ]);
    check(
      results.filter((result) => result.status === "fulfilled").length === 1,
      "Concurrent connections overwrote each other",
    );
    const stale = await app.readIntent();
    if (stale) check(await app.discard(stale), "Original blocked draft not recoverable");
    await rejects(
      app.manage(
        "updateTournamentConfiguration",
        [app.id, { ...config, location: "Stale grounds" }],
        revision,
      ),
      "stale tournament revision",
    );
    const staleIntent = await app.readIntent();
    check(staleIntent, "Conflict did not retain the exact operation");
    await rejects(app.retry(staleIntent), "stale intent recovery must not rebase");
    check(await app.discard(staleIntent), "Original stale draft not recoverable");
    peer.repository.close();
    await rejects(peerApp.readManagement(), "closed IndexedDB connection");
  } finally {
    peer.repository.close();
  }
  const read = await current();
  const command: Command<"updateTournamentConfiguration"> = {
    ...presentation(),
    operation: "updateTournamentConfiguration",
    operationId: crypto.randomUUID(),
    tournamentId: app.id,
    authority: profile.entry.authority,
    capabilityId: profile.entry.management!.capabilityId,
    expected: { tournament: read.revision, matches: {} },
    arguments: [app.id, { ...config, description: "Recovered after reload" }],
  };
  await host.repository.enqueue(command, profile.entry.management!.token, true);
  return "Scoped and expired reads, unauthorized write, spectator privacy, concurrent writers, explicit stale recovery and unavailable storage.";
}

async function restarted() {
  clock.now = 101;
  const ctx = (await current()).context;
  check(
    ctx.matches.length === 5 && ctx.matches.every((m) => m.status === "completed"),
    "Persisted fixture results missing",
  );
  const final = resolveDraw(ctx.playoff!.draw, ctx.matches, ctx.deliveries).at(-1);
  check(
    final?.winner && final.match && (await app.readScore(final.match.id)).award,
    "Reload lost tournament champion or award",
  );
  check(
    !navigator.onLine && navigator.serviceWorker.controller,
    "Reload was not served by the worker while offline",
  );
  const intent = await app.readIntent();
  check(
    intent && (await app.pending())[0]?.operationId === intent.operationId,
    "Reload lost original command identity",
  );
  await app.retry(intent);
  check(
    !(await app.readIntent()) && !(await app.pending()).length,
    "Recovered intent still pending",
  );
  check(
    (await current()).context.tournament.description === "Recovered after reload",
    "Recovered change was not committed",
  );
  await waitFor(() => button(config.name), "Offline tournament selection was not restored");
  return "Reload restored completed tournament and awards, and committed the retained draft using its original operation ID.";
}


const uiTitle = "Phone Workflow Cup";

function allButtons(label: string) {
  return [...document.querySelectorAll<HTMLElement>("button, a")]
    .filter(element => element.textContent?.trim() === label && !element.matches(":disabled"));
}

async function press(label: string, index = 0) {
  await waitFor(() => allButtons(label)[index], "Missing control: " + label);
  allButtons(label)[index]!.click();
}

const find = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<T>(selector);
function setField(field: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement, value: string) {
  const prototype = Object.getPrototypeOf(field);
  Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(field, value);
  field.dispatchEvent(new Event(field instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
}
function numericField(label: string, value: string) {
  const node = [...document.querySelectorAll("label")].find(node => node.textContent === label);
  const input = node?.parentElement?.querySelector<HTMLInputElement>("input");
  check(input, "Missing field: " + label);
  setField(input, value);
}
async function tab(label: string) {
  const locate = () => [...document.querySelectorAll<HTMLElement>("[role=tab]")]
    .find(node => node.textContent?.trim().toLowerCase() === label.toLowerCase());
  await waitFor(() => locate() || button(label), "Missing tab: " + label);
  const node = locate();
  if (node) node.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }));
  else button(label)!.click();
}
async function observedRevision(revision: number) {
  await waitFor(() => document.body.innerText.split("\n").some(line => line.endsWith("Local revision " + revision)), "Local save not acknowledged: " + revision);
}
async function uploadLogo(selector: string) {
  const input = find<HTMLInputElement>(selector);
  check(input, "Missing logo file input");
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 16;
  canvas.getContext("2d")!.fillRect(0, 0, 16, 16);
  const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve));
  check(blob, "Could not prepare test PNG");
  const data = new DataTransfer();
  data.items.add(new File([blob], "logo.png", { type: "image/png" }));
  input.files = data.files;
  input.dispatchEvent(new Event("change", { bubbles: true }));
  await waitFor(() => input.closest("form")?.querySelector("img[src^='data:image/']"), "Offline logo preview");
}

async function uiSetup() {
  check(!navigator.onLine, "UI tournament started online");
  await press("New tournament slot");
  await press("Create tournament on this phone");
  await waitFor(() => find("input[placeholder='e.g. Colombo Premier League']"), "Missing creation form");
  setField(find<HTMLInputElement>("input[placeholder='e.g. Colombo Premier League']")!, uiTitle);
  numericField("Overs", "1");
  numericField("Balls / over", "1");
  numericField("Players / side", "2");
  await uploadLogo("input#tournament-logo");
  await press("Create tournament");
  await observedRevision(1);

  // Trusted test activation only: install a known eligible scorer after genesis.
  // The assignment below still has to go through the tournament administrator UI.
  delegatedActor = crypto.randomUUID();
  await host.administration.replacePolicy(app.id, {
    ...initialPolicy, generation: 1,
    activeActors: [mobileOwner, delegatedActor], offlineActors: [mobileOwner, delegatedActor],
    scorerDirectory: { "scorer@example.test": delegatedActor },
  });

  await press("Edit tournament");
  await waitFor(() => find("input[placeholder='e.g. Colombo Premier League']"), "Missing settings");
  setField(find<HTMLInputElement>("input[placeholder='e.g. Colombo Premier League']")!, uiTitle + " 2026");
  await press("Save changes");
  await observedRevision(2);

  const teams = ["Waves", "Rovers", "Sharks", "Kings"];
  for (const [index, name] of teams.entries()) {
    await tab("teams");
    await press("Add team");
    await waitFor(() => find("[aria-label='Captain name']"), "Missing squad form");
    const teamName = [...document.querySelectorAll("label")]
      .find(label => label.textContent?.trim() === "Team name")?.querySelector<HTMLInputElement>("input");
    check(teamName, "Missing team name field");
    setField(teamName, name);
    setField(find<HTMLInputElement>("[aria-label='Captain name']")!, name + " Captain");
    setField(find<HTMLInputElement>("[aria-label='Vice-Captain name']")!, name + " Deputy");
    if (index === 0) await uploadLogo("input[aria-label='Choose team logo']");
    await press("Save team");
    await observedRevision(3 + index);
  }
  for (let index = 0; index < 2; index++) {
    await tab("points");
    await press("Create new group");
    await waitFor(() => find("input[placeholder='Group A']"), "Missing group editor");
    setField(find<HTMLInputElement>("input[placeholder='Group A']")!, ["Group A", "Group B"][index]!);
    for (const name of teams.slice(index * 2, index * 2 + 2)) {
      const label = [...document.querySelectorAll("label")]
        .find(node => node.textContent?.trim() === name && node.querySelector("input[type=checkbox]"));
      check(label, "Missing group choice: " + name);
      label.querySelector<HTMLInputElement>("input")!.click();
    }
    await press("Save group");
    await observedRevision(7 + index);
  }
  for (let index = 0; index < 2; index++) {
    await tab("matches");
    await press("Generate Fixtures");
    await waitFor(() => find("#generator-group"), "Missing generator");
    const input = find<HTMLSelectElement>("#generator-group")!;
    setField(input, input.options[index + 1]!.value);
    await press("Generate preview");
    await press("Confirm & Create Matches");
    await observedRevision(9 + index);
    await waitFor(() => !find("#generator-group"), "Generator did not close after saving");
  }
  await press("Assign scorer");
  await waitFor(() => find("input[type=email]"), "Missing assignment dialog");
  setField(find<HTMLInputElement>("input[type=email]")!, "scorer@example.test");
  await press("Confirm assignment");
  await observedRevision(11);
  return "Offline UI: created tournament, uploaded logos, edited settings, saved four squads and two groups, generated fixtures and assigned a scorer.";
}

async function matchLink(id: string, label = "Start match") {
  const locate = () => [...document.querySelectorAll<HTMLAnchorElement>('a[href="#match-' + id + '"]')]
    .find(node => node.textContent?.trim() === label);
  await tab("matches");
  await waitFor(locate, "Missing match link " + id + " " + label);
  locate()!.click();
}
async function lineup(batting: string[], bowling: string[]) {
  await press("Select batsmen");
  await press(batting[0]!);
  await press(batting[1]!);
  await press("Confirm batsmen");
  await press("Select bowler");
  await press(bowling[0]!);
  await press("Continue");
}
async function scoreUi(match: Awaited<ReturnType<typeof current>>["context"]["matches"][number], tie = false, undo = false) {
  await matchLink(match.id);
  await press(match.team_a);
  await press("Bat");
  await press("Confirm toss");
  await lineup(match.team_a_players, match.team_b_players);
  await press("1");
  await waitFor(() => document.body.innerText.toLowerCase().includes("second innings"), "No innings break");
  if (undo) {
    const beforeUndo = (await current()).revision;
    await press("Undo last ball");
    await press("Undo ball");
    await observedRevision(beforeUndo + 1);
    // Undo restores the first-innings lineup. Wait for those scorer controls,
    // not for the stale second-innings picker rendered during its refresh.
    await press("2");
    await waitFor(() => document.body.innerText.toLowerCase().includes("second innings"), "Rescore did not advance");
  }
  await lineup(match.team_b_players, match.team_a_players);
  await press(tie ? "1" : "4");
  if (tie) {
    await press("Start Super Over");
    await lineup(match.team_b_players, match.team_a_players);
    for (let n = 0; n < 6; n++) {
      const revision = (await current()).revision;
      await press("0");
      await observedRevision(revision + 1);
      await waitFor(() => button("0")?.matches(":enabled") || document.body.innerText.toLowerCase().includes("super over chase"), "Super Over ball not accepted");
    }
    await lineup(match.team_a_players, match.team_b_players);
    await press("1");
  }
  await waitFor(() => button("Save Man of the Match on this phone")?.matches(":enabled"), "Result not accepted");
}
async function localCorrection(matchId: string, invalid = false) {
  await matchLink(matchId, "Scoring controls");
  await tab("Balls");
  await waitFor(() => find<HTMLSelectElement>("#correction-ball")?.options[1], "No recorded delivery in correction UI");
  const select = find<HTMLSelectElement>("#correction-ball")!;
  setField(select, select.options[1]!.value);
  const field = (label: string) => [...document.querySelectorAll("label")]
    .find(node => node.firstChild?.textContent?.trim() === label);
  setField(field("Runs off bat")!.querySelector("input")!, invalid ? "0" : "1");
  if (invalid) {
    setField(field("Extra type")!.querySelector("select")!, "wide");
    setField(field("Extra runs")!.querySelector("input")!, "1");
  }
  setField(field("Reason")!.querySelector("input")!, invalid ? "Inspect retained invalid correction" : "Correct book entry");
  await press("Save correction on this phone");
  await waitFor(() => invalid ? document.body.innerText.includes("original change needs attention") : select.value === "", "Correction outcome not visible");
}
async function uiFinish() {
  check(!navigator.onLine, "Scoring was not offline");
  const firstRound = (await current()).context.matches;
  await scoreUi(firstRound[0]!, false, true);
  await press("← Matches");
  await scoreUi(firstRound[1]!);
  await press("← Matches");
  await localCorrection(firstRound[0]!.id);
  await press("← Matches");
  await tab("playoffs");
  await waitFor(() => find("select[aria-label='Playoff format']"), "Playoff builder not available");
  setField(find<HTMLSelectElement>("select[aria-label='Playoff format']")!, "single");
  await press("Approve draw & create fixtures");
  const semifinals = (await waitForFixtures(4)).matches.filter(match => !firstRound.some(m => m.id === match.id));
  for (const match of semifinals) {
    await scoreUi(match);
    await press("← Matches");
  }
  const { matches } = await waitForFixtures(5);
  const final = matches.find(m => ![...firstRound, ...semifinals].some(previous => previous.id === m.id));
  check(final, "Missing final");
  await matchLink(final.id);
  await press("Cancel fixture");
  await waitFor(() => document.body.innerText.includes("This match was cancelled."), "Cancellation did not commit");
  await press("\u2190 Matches");
  const afterCancellation = await waitForFixtures(6);
  const replacement = afterCancellation.matches.find(m => !matches.some(previous => previous.id === m.id));
  check(replacement, "No replacement after cancelling the final");
  await scoreUi(replacement, true);
  await press("Save Man of the Match on this phone");
  await waitFor(() => button("Recalculate Man of the Match"), "Award was not saved");
  await tab("Scorecard");
  await waitFor(() => [...document.querySelectorAll("th")].some(th => th.textContent === "Batter"), "Missing offline scorecard");
  await press("← Matches");
  await localCorrection(firstRound[0]!.id, true);
  return "Offline UI: scored groups, undid and corrected a ball, approved the draw, scored semifinals and a Super Over final, saved award and retained a rejected change.";
}
async function uiReload() {
  check(!navigator.onLine && navigator.serviceWorker.controller, "Not a controlled offline launch");
  await press(uiTitle + " 2026");
  await waitFor(() => document.body.innerText.includes("original change needs attention"), "Original change missing after restart");
  await press("Finish session and allow updates");
  await waitFor(() => document.body.innerText.includes("Resolve pending changes from all scorers"), "Release did not recheck the retained draft");
  find("details summary")!.click();
  await press("Check or retry original change");
  await waitFor(() => button("Download and discard draft")?.matches(":enabled"), "Recovery did not retain rejection");
  await press("Download and discard draft");
  await waitFor(() => document.body.innerText.includes("No pending change in this local session."), "Draft was not discarded");
  await tab("playoffs");
  const ctx = (await current()).context;
  const final = resolveDraw(ctx.playoff!.draw, ctx.matches, ctx.deliveries).at(-1);
  check(final?.winner && final.match, "Completed draw missing after restart");
  await matchLink(final.match.id, "Scoring controls");
  await waitFor(() => button("Recalculate Man of the Match"), "Award did not survive restart");
  check(ctx.tournament.logo_url?.startsWith("data:image/") && ctx.teams.some(team => team.logo_url?.startsWith("data:image/")), "Logo data did not survive restart");
  check(requests.length === 0, "Unexpected fetches: " + requests.join(", "));
  return "Offline activated launch recovered completed tournament, logos, award, and original draft through recovery controls.";
}

async function uiOpenExisting() {
  await press(uiTitle + " 2026");
  await waitFor(() => document.body.innerText.includes("Authority stays on this phone"), "Could not open second scoring session");
}

async function checkReleaseRace() {
  const lease = await pinMobileWorker(crypto.randomUUID());
  let start!: () => void;
  let complete!: () => void;
  const started = new Promise<void>(resolve => { start = resolve; });
  const blockedWrite = new Promise<void>(resolve => { complete = resolve; });
  let pendingAfterWrite = false;
  const write = lease.runWrite(async () => {
    start();
    await blockedWrite;
    pendingAfterWrite = true;
  });
  await started;
  const release = lease.release(async () => {
    if (pendingAfterWrite) throw new Error("observed pending work inside release fence");
  });
  complete();
  await write;
  const outcome = await release.then(() => "", (error: Error) => error.message);
  check(outcome === "observed pending work inside release fence", "Release raced an admitted write");
  await lease.release(async () => {});
  await rejects(lease.runWrite(async () => {}), "write after release");
}

async function uiReleaseBlocked() {
  await press("Finish session and allow updates");
  await waitFor(() => document.body.innerText.includes("Close the other scoring sessions"), "Concurrent release was not blocked");
}

async function uiRelease() {
  await press("Finish session and allow updates");
  await waitFor(() => button(uiTitle + " 2026"), "Explicit update release failed");
}

Object.assign(window, { phase6: { setup, offline, boundaries, restarted, uiSetup, uiFinish, uiReload, uiRelease, uiOpenExisting, uiReleaseBlocked, checkReleaseRace } });
