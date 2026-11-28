import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ipc } from "@/ipc/types";
import { queryKeys } from "@/lib/queryKeys";
import { Button } from "@/components/ui/button";

export function AiPassWalletSettings() {
  const client = useQueryClient();
  const { data: status } = useQuery({
    queryKey: queryKeys.languageModels.aiPass,
    queryFn: () => ipc.languageModel.getAiPassStatus(),
    networkMode: "always",
  });
  const change = useMutation({
    mutationFn: (disconnect: boolean) =>
      disconnect
        ? ipc.languageModel.disconnectAiPass()
        : ipc.languageModel.connectAiPass(),
    onSettled: () =>
      Promise.all([
        client.invalidateQueries({ queryKey: queryKeys.languageModels.aiPass }),
        client.invalidateQueries({
          queryKey: queryKeys.languageModels.providers,
        }),
        client.invalidateQueries({
          queryKey: queryKeys.languageModels.byProviders,
        }),
      ]),
  });

  if (!status?.configured) return null;
  const remove = status.connected || status.unreadable;
  return (
    <section aria-label="AI Pass" className="mb-4 rounded-lg border p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-sm font-medium">AI Pass</p>
          <p className="text-sm text-muted-foreground">
            {status.connected
              ? "Choose an AI Pass model in the model picker to use your wallet."
              : "Connect your wallet to pay for AI Pass model requests."}
          </p>
        </div>
        <Button
          variant="outline"
          disabled={change.isPending}
          onClick={() => change.mutate(remove)}
        >
          {change.isPending
            ? "Working…"
            : status.unreadable
              ? "Remove saved AI Pass connection"
              : status.connected
                ? "Disconnect AI Pass"
                : "Connect AI Pass"}
        </Button>
      </div>
      {change.error && (
        <p role="alert" className="mt-2 text-sm text-destructive">
          {change.error.message}
        </p>
      )}
    </section>
  );
}
