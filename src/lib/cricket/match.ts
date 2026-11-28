import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import type { Delivery } from "./engine";
import type { MatchRow } from "./match-types";
import { derive } from "./match-derivation";

// Compatibility facade for existing consumers.
export type { MatchRow, LiveState, Derived } from "./match-types";
export { getLive, configOf, battingSide, teamName, teamPlayers, derive } from "./match-derivation";

export type ConnState = "connecting" | "live" | "offline";

/** Loads a match + deliveries and keeps both in sync via realtime. */
export function useLiveMatch(matchId: string) {
  const [match, setMatch] = useState<MatchRow | null>(null);
  const [deliveries, setDeliveries] = useState<Delivery[]>([]);
  const [conn, setConn] = useState<ConnState>("connecting");
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null);
  const [error, setError] = useState<string | null>(null);
  const alive = useRef(true);
  const generation = useRef(0);
  const request = useRef(0);

  const refetch = useCallback(async () => {
    const epoch = generation.current;
    const ticket = ++request.current;
    const result = await supabase.rpc("read_live_match", { _match: matchId });
    let snapshotData: unknown = result.data;
    let snapshotError = result.error;
    // Keep older databases functional while the forward-only snapshot migration
    // is being applied. Normal row-level policies still guard this fallback.
    if (snapshotError?.code === "PGRST202") {
      const [matchResult, deliveryResult] = await Promise.all([
        supabase.from("matches").select("*").eq("id", matchId).maybeSingle(),
        supabase.from("deliveries").select("*").eq("match_id", matchId).order("innings").order("seq"),
      ]);
      if (!matchResult.error && !deliveryResult.error && matchResult.data) {
        snapshotData = { match: matchResult.data, deliveries: deliveryResult.data ?? [] };
        snapshotError = null;
      } else {
        snapshotError = matchResult.error ?? deliveryResult.error ?? snapshotError;
      }
    }
    if (!alive.current || epoch !== generation.current || ticket !== request.current) return false;
    const snapshot = snapshotData && typeof snapshotData === "object" && !Array.isArray(snapshotData)
      ? snapshotData as { match?: MatchRow | null; deliveries?: Delivery[] }
      : null;
    if (snapshotError || !snapshot?.match) {
      // A successful empty result means access was revoked or the match removed.
      // Do not leave a previously public score on a spectator/TV display.
      if (!snapshotError || snapshotError.code === "42501") { setMatch(null); setDeliveries([]); }
      setError(snapshotError?.message ?? "Match not found or no longer public");
      setConn("offline");
      return false;
    }
    setError(null);
    setMatch(snapshot.match);
    setDeliveries(snapshot.deliveries ?? []);
    setLastUpdated(new Date());
    setConn("live");
    return true;
  }, [matchId]);

  useEffect(() => {
    alive.current = true;
    generation.current++;
    setMatch(null);
    setDeliveries([]);
    setError(null);
    setConn("connecting");
    setLastUpdated(null);
    let subscribed = true;
    let connectionVersion = 0;
    refetch();
    const channel = supabase
      .channel(`match-${matchId}-${Math.random().toString(36).slice(2)}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "matches", filter: `id=eq.${matchId}` }, () => {
        if (!subscribed) return;
        void refetch();
      })
      .on("postgres_changes", { event: "*", schema: "public", table: "deliveries", filter: `match_id=eq.${matchId}` }, () => {
        if (!subscribed) return;
        void refetch();
      })
      .subscribe((status) => {
        if (!subscribed) return;
        const connection = ++connectionVersion;
        if (status === "SUBSCRIBED") {
          // Establish the reconnect snapshot before declaring the stream live.
          // Consumers must not mistake missed historical balls for new events.
          setConn("connecting");
          void refetch().then((ok) => { if (subscribed && connection === connectionVersion && !ok) setConn("offline"); });
        } else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED") setConn("offline");
      });
    const off = () => setConn("offline");
    const refresh = () => { void refetch(); };
    const visible = () => { if (document.visibilityState === "visible") refresh(); };
    const poll = window.setInterval(refresh, 5000);
    window.addEventListener("offline", off);
    window.addEventListener("online", refresh);
    document.addEventListener("visibilitychange", visible);
    return () => {
      subscribed = false;
      alive.current = false;
      generation.current++;
      window.clearInterval(poll);
      window.removeEventListener("offline", off);
      window.removeEventListener("online", refresh);
      document.removeEventListener("visibilitychange", visible);
      supabase.removeChannel(channel);
    };
  }, [matchId, refetch]);

  const derived = useMemo(() => (match ? derive(match, deliveries) : null), [match, deliveries]);
  return { match, setMatch, deliveries, setDeliveries, derived, conn, lastUpdated, error, refetch };
}
