import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { QueryClient, QueryClientProvider, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Toaster } from "@/components/ui/sonner";
import { Button } from "@/components/ui/button";
import { TournamentForm } from "./tournament-form";
import { TournamentPage } from "./tournament-page";
import { ScoreWorkspace } from "@/routes/_authenticated/score.$matchId";
import { pinMobileWorker, type MobileWorkerSession } from "@/lib/pwa";
import { resolveDraw } from "@/lib/cricket/playoffs";
import { derive } from "@/lib/cricket/match-derivation";
import type { ScoreOperation } from "@/lib/cricket/scoring-types";
import type { MobileApplication } from "@/lib/mobile/application";
import { MobileUiContext, useMobileUi } from "@/lib/mobile/ui-context";
import type { Command } from "@/lib/protocol/protocol";

const message = (error: unknown) =>
  error instanceof Error ? error.message : "Local storage is unavailable.";

function download(name: string, value: unknown) {
  const url = URL.createObjectURL(
    new Blob([JSON.stringify(value, null, 2)], { type: "application/json" }),
  );
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function useConnectivity() {
  const [online, setOnline] = useState(() => navigator.onLine);
  useEffect(() => {
    const update = () => setOnline(navigator.onLine);
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => {
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
    };
  }, []);
  return online;
}

function LocalStorageStatus() {
  const [status, setStatus] = useState("");
  const check = async (request = false) => {
    try {
      const storage = navigator.storage;
      if (!storage) return setStatus("Storage protection and quota could not be checked.");
      const persistent = request ? await storage.persist?.() : await storage.persisted?.();
      const estimate = await storage.estimate?.();
      const nearlyFull =
        estimate?.quota && estimate.usage !== undefined && estimate.usage / estimate.quota >= 0.85;
      setStatus(
        [
          persistent
            ? "Browser granted persistent storage."
            : "Storage is not protected from browser eviction.",
          nearlyFull ? "Storage is nearly full. Free space before scoring." : "",
        ]
          .filter(Boolean)
          .join(" "),
      );
    } catch {
      setStatus("Storage protection and quota could not be checked.");
    }
  };
  useEffect(() => {
    void check();
  }, []);
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs">
      <span>{status}</span>
      <Button size="sm" variant="ghost" onClick={() => void check(true)}>
        Request storage protection
      </Button>
    </div>
  );
}

function LocalRecovery({ app, reload }: { app: MobileApplication; reload: () => Promise<void> }) {
  const pending = useQuery({
    queryKey: ["mobile-intent", app.id],
    queryFn: async () => ({
      intent: await app.readIntent(),
      drafts: await app.pending(),
    }),
    refetchInterval: 2500,
  });
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const run = async (action: () => Promise<unknown>) => {
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
      await pending.refetch();
      await reload();
    }
  };
  const command = pending.data?.intent ?? pending.data?.drafts[0];
  const isPending =
    !!command && !!pending.data?.drafts.some((draft) => draft.operationId === command.operationId);
  const discard = (draft: Command) =>
    run(async () => {
      if (
        !confirm(
          "Download this private draft and discard the pending change? The accepted tournament is not changed.",
        )
      )
        return;
      download("crease-private-draft.json", draft);
      if (!(await app.discard(draft)))
        throw new Error("The draft changed in another connection. Check the original outcome.");
    });
  return (
    <details className="rounded-lg border bg-card p-3">
      <summary className="cursor-pointer text-sm font-semibold">
        Local recovery {command ? "· original change needs attention" : ""}
      </summary>
      <div className="mt-3 grid gap-2 text-sm">
        {pending.error && <p role="alert">{message(pending.error)}</p>}
        {command ? (
          <>
            <p>
              {isPending ? "Not yet committed" : "Check the original save outcome"} ·{" "}
              {command.operation}
            </p>
            <Button disabled={busy} onClick={() => void run(() => app.retry(command))}>
              Check or retry original change
            </Button>
            {!isPending && command.operation === "applyScoreOperation" && (
              <Button variant="outline" disabled={busy} onClick={() => void run(async () => {
                await app.resolveAcceptedScore(command);
                toast.success("Original score was already accepted. No change was replayed.");
              })}>
                Confirm accepted score with current authorization
              </Button>
            )}
            {isPending && (
              <Button variant="outline" disabled={busy} onClick={() => void discard(command)}>
                Download and discard draft
              </Button>
            )}
          </>
        ) : (
          <p>No pending change in this local session.</p>
        )}
        <p className="text-muted-foreground">
          Frozen exports require separate authorization. Downloads are private and unencrypted.
        </p>
        {app.entry.management && (
          <Button
            variant="outline"
            disabled={busy}
            onClick={() =>
              void run(async () =>
                download("crease-frozen-checkpoint.json", await app.readRecovery()),
              )
            }
          >
            Export frozen checkpoint
          </Button>
        )}
        <Button
          variant="outline"
          disabled={busy}
          onClick={() =>
            void run(async () =>
              download("crease-private-actor-drafts.json", await app.readActorDrafts()),
            )
          }
        >
          Export own frozen drafts
        </Button>
        {error && (
          <p role="alert" className="text-destructive">
            {error}
          </p>
        )}
      </div>
    </details>
  );
}

function LocalScore({ id, revisionChanged }: { id: string; revisionChanged: () => Promise<void> }) {
  const mobile = useMobileUi()!;
  const app = mobile.app;
  const online = useConnectivity();
  const query = useQuery({
    queryKey: ["mobile-score", app.id, id],
    queryFn: async () => ({
      ...(await app.readScore(id)),
      pending: !!(await app.readIntent()) || !!(await app.pending()).length,
    }),
    refetchInterval: 3000,
  });
  const [busy, setBusy] = useState(false);
  const locked = useRef(false);
  const [error, setError] = useState("");
  // A reopened match can have a cached score at an older tournament revision.
  // Do not expose write controls until this mount has read a current snapshot.
  const data = query.isError || !query.isFetchedAfterMount ? undefined : query.data;
  const snapshot = data?.snapshot;
  const match = snapshot?.match ?? null;
  const deliveries = snapshot?.deliveries ?? [];
  const derived = useMemo(
    () => (snapshot ? derive(snapshot.match, snapshot.deliveries) : null),
    [snapshot],
  );
  const mutate = async (change: Omit<ScoreOperation, "id">) => {
    if (!match || !data || locked.current || data.pending) return false;
    locked.current = true;
    setBusy(true);
    setError("");
    try {
      const id = crypto.randomUUID();
      await app.score(
        "applyScoreOperation",
        [match.id, match.score_revision, { ...change, id }],
        data.authority.revision,
        match,
        id,
      );
      return true;
    } catch (e) {
      setError(message(e));
      return false;
    } finally {
      await query.refetch();
      locked.current = false;
      setBusy(false);
      void revisionChanged();
    }
  };
  const refetch = async () => {
    await query.refetch();
  };
  return (
    <MobileUiContext.Provider
      value={{
        ...mobile,
        revision: data?.authority.revision ?? mobile.revision,
        features: data?.features ?? mobile.features,
      }}
    >
      <ScoreWorkspace
        lm={{
          match,
          deliveries,
          derived,
          mutate,
          pending: data?.pending ? 1 : 0,
          syncing: busy,
          conflict: !!data?.pending,
          useServer: refetch,
          refetch,
          online,
          error: error || (query.error ? message(query.error) : null),
          lastUpdated: query.dataUpdatedAt ? new Date(query.dataUpdatedAt) : null,
          conn: online ? "live" : "offline",
        }}
      />
    </MobileUiContext.Provider>
  );
}

const inactiveFeatures = {
  offline: false,
  branding: false,
  fixtures: false,
  awards: false,
  honours: false,
  tv: false,
};

function TournamentSession({ app, worker, back }: { app: MobileApplication; worker: MobileWorkerSession; back: () => void }) {
  const [updateError, setUpdateError] = useState("");
  const [releasing, setReleasing] = useState(false);
  const client = useQueryClient();
  const [screen, setScreen] = useState<"summary" | "create" | "settings">("summary");
  const [match, setMatch] = useState<string>();
  const online = useConnectivity();
  const session = useQuery({
    queryKey: ["mobile-session", app.id],
    queryFn: () => app.readManagement(),
    enabled: !!app.entry.management,
    refetchInterval: 2500,
  });
  const spectator = useQuery({
    queryKey: ["mobile-presence", app.id],
    queryFn: () => app.localPresence(),
  });
  const reload = useCallback(async () => {
    await Promise.all([
      client.invalidateQueries({ queryKey: ["mobile-session", app.id] }),
      client.invalidateQueries({ queryKey: ["mobile-presence", app.id] }),
      client.invalidateQueries({ queryKey: ["tournament", app.id] }),
      client.invalidateQueries({ queryKey: ["playoffs", app.id] }),
      client.invalidateQueries({ queryKey: ["mobile-intent", app.id] }),
      client.invalidateQueries({ queryKey: ["match-award"] }),
    ]);
  }, [app, client]);
  useEffect(() => app.subscribe(() => void reload()), [app, reload]);
  const exists = spectator.data !== null && spectator.data !== undefined;
  const state = session.isError ? undefined : session.data;
  const readyForUpdate = (context: NonNullable<typeof state>["context"]) =>
    context.matches.every(m => ["completed", "abandoned", "cancelled"].includes(m.status)) &&
    (!context.playoff?.approved ||
      resolveDraw(context.playoff.draw, context.matches, context.deliveries).at(-1)?.status === "completed");
  const release = async () => {
    if (releasing || !confirm("Finish this Mobile session and allow updates? Accepted tournament records stay on this phone."))
      return;
    setReleasing(true);
    setUpdateError("");
    try {
      await worker.release(async () => {
        const latest = await app.readManagement(true);
        if (latest.unsettled)
          throw new Error("Resolve pending changes from all scorers before allowing an update.");
        if (!readyForUpdate(latest.context))
          throw new Error("Finish the remaining matches before allowing an update.");
      });
      toast.success("Updates allowed after all Crease windows close.");
      back();
    } catch (error) {
      setUpdateError(message(error));
    } finally {
      setReleasing(false);
    }
  };
  const closeEditor = async () => {
    setScreen("summary");
    await reload();
  };
  const features =
    state?.features ??
    (screen === "create"
      ? { ...inactiveFeatures, ...app.entry.creationFeatures }
      : inactiveFeatures);

  return (
    <MobileUiContext.Provider
      value={{
        app,
        revision: state?.revision ?? 0,
        tournamentName: state?.context.tournament.name,
        features,
        openScore: setMatch,
        openSettings: () => setScreen("settings"),
        back: match ? () => setMatch(undefined) : back,
      }}
    >
      <header className="mx-auto grid max-w-5xl gap-2 border-b bg-background p-4">
        <div role="status" className="flex flex-wrap items-center justify-between gap-2 text-sm">
          <strong>Mobile · Authority stays on this phone</strong>
          <span>{online ? "Online" : "Offline"} · Cloud sync not available</span>
        </div>
        {state && (
          <p className="text-xs text-muted-foreground">
            Saved on this phone · Local revision {state.revision}
          </p>
        )}
        {app.entry.management && state && readyForUpdate(state.context) && (
          <Button size="sm" variant="outline" disabled={releasing} onClick={() => void release()}>
            Finish session and allow updates
          </Button>
        )}
        {updateError && <p role="alert">{updateError}</p>}
        <LocalStorageStatus />
        <LocalRecovery app={app} reload={reload} />
        {spectator.error && <p role="alert">{message(spectator.error)}</p>}
      </header>
      {match ? (
        <LocalScore key={match} id={match} revisionChanged={reload} />
      ) : screen === "create" && !exists ? (
        <main className="mx-auto max-w-3xl p-4">
          <h1 className="mb-5 text-xl font-bold">Create local tournament</h1>
          <TournamentForm onSaved={closeEditor} onCancel={() => setScreen("summary")} />
        </main>
      ) : screen === "settings" && state ? (
        <main className="mx-auto max-w-3xl p-4">
          <h1 className="mb-5 text-xl font-bold">Tournament settings</h1>
          <TournamentForm
            tournament={state.context.tournament}
            onSaved={closeEditor}
            onCancel={() => setScreen("summary")}
          />
        </main>
      ) : state ? (
        <TournamentPage tournamentId={app.id} management />
      ) : (
        <main className="mx-auto max-w-3xl space-y-4 p-4">
          <Button variant="ghost" onClick={back}>
            Back to tournaments
          </Button>
          {!exists && spectator.isSuccess && app.entry.creation && (
            <Button onClick={() => setScreen("create")}>Create tournament on this phone</Button>
          )}
          {exists &&
            !app.entry.management &&
            app.entry.scoring &&
            (app.entry.matchIds ?? []).map((id) => (
              <Button variant="outline" key={id} onClick={() => setMatch(id)}>
                Open assigned match {id.slice(0, 8)}
              </Button>
            ))}
          {(exists || !app.entry.creation) && session.error && (
            <p role="alert">{message(session.error)}. Accepted records remain on this phone.</p>
          )}
        </main>
      )}
    </MobileUiContext.Provider>
  );
}

/** The host passes an activated application port, never a browser-selected trust root. */
export function MobileEdition({
  tournaments,
  test = false,
}: {
  tournaments: readonly MobileApplication[];
  test?: boolean;
}) {
  const [client] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: { networkMode: "always", retry: false },
          mutations: { networkMode: "always" },
        },
      }),
  );
  const [selected, setSelected] = useState<{ app: MobileApplication; worker: MobileWorkerSession }>();
  const opening = useRef(false);
  useEffect(() => {
    const restore = (event: PageTransitionEvent) => { if (event.persisted) setSelected(undefined); };
    window.addEventListener("pageshow", restore);
    return () => window.removeEventListener("pageshow", restore);
  }, []);
  useEffect(() => () => selected?.worker.close(), [selected]);
  const [launchError, setLaunchError] = useState("");
  const open = async (app: MobileApplication) => {
    if (opening.current) return;
    opening.current = true;
    setLaunchError("");
    try {
      const worker = await pinMobileWorker(app.id);
      setSelected({ app: app.forSession(worker), worker });
    } catch (error) {
      setLaunchError(message(error));
    } finally {
      opening.current = false;
    }
  };
  return (
    <QueryClientProvider client={client}>
      {test && (
        <p className="bg-amber-50 p-2 text-center text-sm text-amber-950">
          Test activation · Not a production credential
        </p>
      )}
      {selected ? (
        <TournamentSession key={selected.app.id} app={selected.app} worker={selected.worker} back={() => {
          selected.worker.close();
          setSelected(undefined);
        }} />
      ) : (
        <main className="mx-auto max-w-lg space-y-4 p-5">
          <h1 className="text-2xl font-bold">Mobile tournaments</h1>
          {launchError && <p role="alert">{launchError}</p>}
          {tournaments.length ? (
            tournaments.map((app) => (
              <TournamentChoice key={app.id} app={app} open={() => void open(app)} />
            ))
          ) : (
            <p role="status">
              This phone has not been activated. Production credential issuance and transfer of
              existing Cloud tournaments are not enabled.
            </p>
          )}
        </main>
      )}
      <Toaster position="top-center" />
    </QueryClientProvider>
  );
}

function TournamentChoice({ app, open }: { app: MobileApplication; open: () => void }) {
  const choice = useQuery({
    queryKey: ["mobile-presence", app.id],
    queryFn: () => app.localPresence(),
  });
  return (
    <Button className="w-full" variant="outline" onClick={open}>
      {choice.data?.name ?? (app.entry.creation ? "New tournament slot" : "Open local session")}
    </Button>
  );
}
