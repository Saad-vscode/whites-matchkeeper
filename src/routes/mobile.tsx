import { createFileRoute } from "@tanstack/react-router";
import { MobileEdition } from "@/components/cricket/mobile-edition";

export const Route = createFileRoute("/mobile")({
  ssr: false,
  head: () => ({ meta: [{ title: "Crease Mobile" }] }),
  component: MobileRoute,
});

function MobileRoute() {
  // No production issuer/activation bootstrap exists in Phase 6. The test
  // host imports MobileEdition directly and supplies an isolated signed session.
  return <MobileEdition tournaments={[]} />;
}
