import type { ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { useMobileUi } from "@/lib/mobile/ui-context";

export function MatchNavigation({
  score,
  matchId,
  className,
  children,
}: {
  score?: boolean;
  matchId: string;
  className?: string | undefined;
  children: ReactNode;
}) {
  const mobile = useMobileUi();
  if (mobile)
    return (
      <a
        href={"#match-" + matchId}
        className={className}
        onClick={(event) => {
          event.preventDefault();
          mobile.openScore(matchId);
        }}
      >
        {children}
      </a>
    );
  return (
    <Link
      to={score ? "/score/$matchId" : "/match/$matchId"}
      params={{ matchId }}
      className={className}
    >
      {children}
    </Link>
  );
}
