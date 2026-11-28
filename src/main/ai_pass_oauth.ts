import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import {
  AI_PASS_CALLBACK_PATH,
  AI_PASS_ORIGIN,
  AI_PASS_PORT,
  AI_PASS_REDIRECT,
} from "@/shared/ai_pass_provider";
import { DyadError, DyadErrorKind } from "@/errors/dyad_error";

export function authorizeAiPass(
  clientId: string,
  openExternal: (url: string) => Promise<void>,
  exchange: (code: string, verifier: string) => Promise<void>,
): Promise<void> {
  const state = randomBytes(32).toString("base64url");
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const login = new URL("/oauth2/authorize", AI_PASS_ORIGIN);
  login.search = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: AI_PASS_REDIRECT,
    scope: "api:access",
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
  }).toString();

  return new Promise<void>((resolve, reject) => {
    let claimed = false;
    const finish = (error?: unknown) => {
      clearTimeout(timeout);
      server.close();
      if (error) reject(error);
      else resolve();
    };
    const server = createServer(async (req, res) => {
      let callback: URL;
      try {
        callback = new URL(req.url ?? "", AI_PASS_REDIRECT);
      } catch {
        res.writeHead(400).end();
        return;
      }
      if (
        claimed ||
        req.method !== "GET" ||
        callback.pathname !== AI_PASS_CALLBACK_PATH ||
        callback.searchParams.get("state") !== state
      ) {
        res.writeHead(400).end();
        return;
      }
      const code = callback.searchParams.get("code");
      if (!code && !callback.searchParams.has("error")) {
        res.writeHead(400).end();
        return;
      }
      claimed = true;
      clearTimeout(timeout);
      try {
        if (!code || callback.searchParams.has("error")) {
          throw new DyadError(
            "AI Pass connection was declined.",
            DyadErrorKind.Auth,
          );
        }
        await exchange(code, verifier);
        res
          .writeHead(200, {
            "Content-Type": "text/plain; charset=utf-8",
            "Cache-Control": "no-store",
          })
          .end("AI Pass connected. You can return to Dyad.");
        finish();
      } catch (error) {
        res
          .writeHead(400, {
            "Content-Type": "text/plain; charset=utf-8",
            "Cache-Control": "no-store",
          })
          .end("AI Pass could not connect. Return to Dyad to try again.");
        finish(error);
      }
    });
    const timeout = setTimeout(
      () =>
        finish(
          new DyadError("AI Pass sign-in timed out.", DyadErrorKind.External),
        ),
      120_000,
    );
    server.once("error", () =>
      finish(
        new DyadError(
          "Could not open the AI Pass callback port.",
          DyadErrorKind.External,
        ),
      ),
    );
    server.listen(AI_PASS_PORT, "127.0.0.1", () => {
      void openExternal(login.href).catch(() => {
        if (!claimed) {
          finish(
            new DyadError(
              "Could not open AI Pass sign-in in your browser.",
              DyadErrorKind.External,
            ),
          );
        }
      });
    });
  });
}
