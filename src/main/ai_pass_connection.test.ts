// @vitest-environment node
import { generateText } from "ai";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { describe, expect, it, vi } from "vitest";
import { createAiPassConnection } from "./ai_pass_connection";
import { AI_PASS_API, AI_PASS_REDIRECT } from "@/shared/ai_pass_provider";

vi.mock("electron", () => ({ app: {}, safeStorage: {}, shell: {} }));
vi.mock("./safe_storage", () => ({ decryptSafeStorageBuffer: vi.fn() }));

const model = "fixture-dyad-chat";
const paid = AI_PASS_API + "/chat/completions";
const catalog = {
  data: [
    {
      id: model,
      name: "Fixture chat",
      capabilities: ["text", "streaming", "tools"],
      methods: ["chat_completions"],
    },
    {
      id: "no-tools",
      capabilities: ["text", "streaming"],
      methods: ["chat_completions"],
    },
  ],
};

function setup(behavior?: "network" | "rate-limit" | "revoked") {
  type Tokens = NonNullable<
    ReturnType<Parameters<typeof createAiPassConnection>[0]["store"]["read"]>
  >;
  let saved: Tokens | null = null;
  let now = 0;
  let refreshes = 0;
  const requests: { url: string; init?: RequestInit }[] = [];
  const store = {
    read: () => saved,
    write: (next: Tokens) => {
      saved = next;
    },
    clear: () => {
      saved = null;
    },
    checkEncryption: vi.fn(),
  };
  const wallet = createAiPassConnection({
    clientId: "fixture-client-id",
    store,
    now: () => now,
    openExternal: vi.fn(),
    authorize: async (_client, _open, exchange) =>
      exchange("fixture-code", "fixture-verifier"),
    fetcher: async (input, init) => {
      const url = String(input);
      requests.push({ url, init });
      if (url.endsWith("/oauth2/token")) {
        const { grantType } = JSON.parse(String(init?.body));
        if (grantType === "refresh_token") refreshes++;
        if (refreshes && behavior === "revoked") {
          return Response.json({ error: "invalid_grant" }, { status: 400 });
        }
        return Response.json({
          access_token: `fixture-access-${refreshes}`,
          refresh_token: `fixture-refresh-${refreshes}`,
          expires_in: 120,
        });
      }
      if (url.includes("/models?")) return Response.json(catalog);
      if (url.endsWith("/oauth2/revoke")) return new Response();
      if (url === paid) {
        if (behavior === "network") throw new TypeError("fetch failed");
        if (behavior === "rate-limit")
          return Response.json({ data: "private response" }, { status: 429 });
        return Response.json({
          id: "fixture-completion",
          object: "chat.completion",
          model,
          choices: [
            {
              index: 0,
              message: {
                role: "assistant",
                content: "Ready for the synthetic app edit.",
              },
              finish_reason: "stop",
            },
          ],
          usage: { prompt_tokens: 12, completion_tokens: 8, total_tokens: 20 },
        });
      }
      throw new Error("Unexpected request");
    },
  });
  return {
    wallet,
    requests,
    store,
    expire: () => {
      now += 130_000;
    },
  };
}

describe("AI Pass wallet", () => {
  it("connects, keeps only capable models, and uses Dyad's provider SDK for one model request", async () => {
    const { wallet, requests } = setup();
    expect(wallet.status().connected).toBe(false);
    await wallet.connect();
    expect(wallet.status().connected).toBe(true);
    expect(JSON.parse(String(requests[0].init?.body))).toEqual({
      clientId: "fixture-client-id",
      grantType: "authorization_code",
      code: "fixture-code",
      codeVerifier: "fixture-verifier",
      redirectUri: AI_PASS_REDIRECT,
    });
    expect((await wallet.getModels()).map(({ apiName }) => apiName)).toEqual([
      model,
    ]);
    await expect(wallet.validateModel("no-tools")).rejects.toThrow(
      "available AI Pass model",
    );
    const provider = createOpenAICompatible({
      name: "ai-pass",
      baseURL: AI_PASS_API,
      fetch: wallet.fetchCompletion,
    });
    const result = await generateText({
      model: provider(model),
      prompt: "Describe this synthetic app edit.",
    });
    expect(result.text).toBe("Ready for the synthetic app edit.");
    const completion = requests.filter(({ url }) => url === paid);
    expect(completion).toHaveLength(1);
    const headers = new Headers(completion[0].init?.headers);
    expect(headers.get("Authorization")).toBe("Bearer fixture-access-0");
    expect(headers.get("X-AIPass-OAuth-Client-Id")).toBe("fixture-client-id");
  });

  it("refreshes once for concurrent requests, then revokes the rotated pair", async () => {
    const { wallet, requests, expire } = setup();
    await wallet.connect();
    expire();
    await Promise.all([
      wallet.fetchCompletion(paid, { method: "POST" }),
      wallet.fetchCompletion(paid, { method: "POST" }),
    ]);
    const exchanges = requests.filter(({ url }) =>
      url.endsWith("/oauth2/token"),
    );
    expect(exchanges).toHaveLength(2);
    expect(JSON.parse(String(exchanges[1].init?.body))).toMatchObject({
      grantType: "refresh_token",
      refreshToken: "fixture-refresh-0",
    });
    await wallet.disconnect();
    const revocations = requests.filter(({ url }) =>
      url.endsWith("/oauth2/revoke"),
    );
    expect(
      revocations.map(({ init }) =>
        (init?.body as URLSearchParams).get("token"),
      ),
    ).toEqual(["fixture-refresh-1", "fixture-access-1"]);
    expect(wallet.status().connected).toBe(false);
  });

  it.each(["network", "rate-limit"] as const)(
    "does not retry a paid %s failure",
    async (behavior) => {
      const { wallet, requests } = setup(behavior);
      await wallet.connect();
      const provider = createOpenAICompatible({
        name: "ai-pass",
        baseURL: AI_PASS_API,
        fetch: wallet.fetchCompletion,
      });
      await expect(
        generateText({ model: provider(model), prompt: "A synthetic prompt." }),
      ).rejects.toThrow(/could not reach|HTTP 429/i);
      expect(requests.filter(({ url }) => url === paid)).toHaveLength(1);
      await expect(
        wallet.fetchCompletion("https://example.test/", { method: "POST" }),
      ).rejects.toThrow("Invalid AI Pass");
      expect(
        requests.some(({ url }) => url.startsWith("https://example.test")),
      ).toBe(false);
    },
  );

  it("clears an expired, revoked connection before any paid request", async () => {
    const { wallet, requests, expire } = setup("revoked");
    await wallet.connect();
    expire();
    await expect(
      wallet.fetchCompletion(paid, { method: "POST" }),
    ).rejects.toThrow("Reconnect");
    expect(wallet.status().connected).toBe(false);
    expect(requests.some(({ url }) => url === paid)).toBe(false);
  });
});
