import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
export { isFinal } from "./tournament-presentation-domain";
export function useTournamentPresentation(id?: string | null) {
  return useQuery({
    queryKey: ["tournament-presentation", id],
    enabled: !!id,
    refetchInterval: 2000,
    retry: false,
    queryFn: async () => {
      const { data, error } = await supabase.rpc("read_tournament_presentation", { _t: id! });
      if (error) throw error;
      return data as { playing: boolean; seconds: number; updated_at?: string };
    },
  });
}
