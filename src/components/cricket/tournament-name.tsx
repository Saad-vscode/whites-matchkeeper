import { useMobileUi } from "@/lib/mobile/ui-context";
import { useTournamentBranding } from "@/lib/cricket/tournament-branding";
export function TournamentName({ id, fallback }: { id: string | null; fallback: string }) {
  const mobile = useMobileUi();
  return mobile ? <>{mobile.tournamentName ?? fallback}</> : <CloudTournamentName id={id} fallback={fallback} />;
}

function CloudTournamentName({ id, fallback }: { id: string | null; fallback: string }) {
  const { data } = useTournamentBranding(id);
  return <>{data?.name ?? fallback}</>;
}
