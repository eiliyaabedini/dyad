// @vitest-environment node

import { createHash } from "node:crypto";
import { expect, it, vi } from "vitest";
import { AI_PASS_REDIRECT } from "@/shared/ai_pass_provider";
import { authorizeAiPass } from "./ai_pass_oauth";

it("exchanges the code from the matching loopback callback with its PKCE verifier", async () => {
  let authorizationUrl: URL | undefined;
  const exchange = vi.fn(async (_code: string, verifier: string) => {
    expect(createHash("sha256").update(verifier).digest("base64url")).toBe(
      authorizationUrl?.searchParams.get("code_challenge"),
    );
  });

  let wrongStatus: number | undefined;
  const firstCallback = new Promise<void>((resolve, reject) => {
    const authorize = authorizeAiPass(
      "fixture-client",
      async (url) => {
        try {
          authorizationUrl = new URL(url);
          const callback = new URL(AI_PASS_REDIRECT);
          callback.searchParams.set("code", "fixture-code");
          callback.searchParams.set("state", "wrong-state");
          wrongStatus = (await fetch(callback)).status;
          expect(exchange).not.toHaveBeenCalled();

          callback.searchParams.set(
            "state",
            authorizationUrl.searchParams.get("state")!,
          );
          expect((await fetch(callback)).status).toBe(200);
          resolve();
        } catch (error) {
          reject(error);
          throw error;
        }
      },
      exchange,
    );
    void authorize.catch(reject);
  });

  await firstCallback;
  expect(wrongStatus).toBe(400);
  expect(authorizationUrl?.searchParams.get("client_id")).toBe(
    "fixture-client",
  );
  expect(authorizationUrl?.searchParams.get("code_challenge_method")).toBe(
    "S256",
  );
  expect(exchange).toHaveBeenCalledOnce();
  expect(exchange).toHaveBeenCalledWith("fixture-code", expect.any(String));
});
