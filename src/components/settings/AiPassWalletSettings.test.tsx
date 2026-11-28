import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { AiPassWalletSettings } from "./AiPassWalletSettings";

const ipc = vi.hoisted(() => ({
  getAiPassStatus: vi.fn(),
  connectAiPass: vi.fn(),
  disconnectAiPass: vi.fn(),
}));

vi.mock("@/ipc/types", () => ({ ipc: { languageModel: ipc } }));

it("connects and disconnects a configured AI Pass wallet", async () => {
  const status = { configured: true, connected: false };
  ipc.getAiPassStatus.mockImplementation(async () => ({ ...status }));
  ipc.connectAiPass.mockImplementation(async () => (status.connected = true));
  ipc.disconnectAiPass.mockImplementation(
    async () => (status.connected = false),
  );

  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={client}>
      <AiPassWalletSettings />
    </QueryClientProvider>,
  );

  fireEvent.click(
    await screen.findByRole("button", { name: "Connect AI Pass" }),
  );
  fireEvent.click(
    await screen.findByRole("button", { name: "Disconnect AI Pass" }),
  );
  await screen.findByRole("button", { name: "Connect AI Pass" });
  expect(ipc.connectAiPass).toHaveBeenCalledOnce();
  expect(ipc.disconnectAiPass).toHaveBeenCalledOnce();
});

it("hides the provider without an app client ID", async () => {
  ipc.getAiPassStatus.mockResolvedValue({
    configured: false,
    connected: false,
  });
  const client = new QueryClient();
  render(
    <QueryClientProvider client={client}>
      <AiPassWalletSettings />
    </QueryClientProvider>,
  );

  await waitFor(() => expect(client.isFetching()).toBe(0));
  expect(screen.queryByRole("region", { name: "AI Pass" })).toBeNull();
});
