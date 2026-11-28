import { app, safeStorage, shell } from "electron";
import { APICallError } from "@ai-sdk/provider";
import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { DyadError, DyadErrorKind } from "@/errors/dyad_error";
import type { LanguageModel } from "@/ipc/types/language-model";
import {
  AI_PASS_API,
  AI_PASS_ORIGIN,
  AI_PASS_REDIRECT,
} from "@/shared/ai_pass_provider";
import { authorizeAiPass } from "./ai_pass_oauth";
import { decryptSafeStorageBuffer } from "./safe_storage";

const tokenResponse = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1),
  expires_in: z.number().positive().finite(),
});

const tokenRecord = z.object({
  clientId: z.string().min(1),
  access: z.string().min(1),
  refresh: z.string().min(1),
  expiresAt: z.number().finite(),
});

type TokenRecord = z.infer<typeof tokenRecord>;

type TokenStore = {
  read: () => TokenRecord | null;
  write: (tokens: TokenRecord) => void;
  clear: () => void;
  checkEncryption: () => void;
};

const cannotConnect = () =>
  new DyadError("Connect AI Pass in Model Providers.", DyadErrorKind.Auth);

function createEncryptedStore(): TokenStore {
  const file = () => join(app.getPath("userData"), "ai-pass-wallet.enc");
  const checkEncryption = () => {
    if (
      !safeStorage.isEncryptionAvailable() ||
      (process.platform === "linux" &&
        safeStorage.getSelectedStorageBackend() === "basic_text")
    ) {
      throw new DyadError(
        "Unlock your system credential store to connect AI Pass.",
        DyadErrorKind.Precondition,
      );
    }
  };
  return {
    checkEncryption,
    read() {
      try {
        return tokenRecord.parse(
          JSON.parse(decryptSafeStorageBuffer(readFileSync(file()))),
        );
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
        throw new DyadError(
          "Could not read the saved AI Pass connection.",
          DyadErrorKind.Precondition,
        );
      }
    },
    write(tokens) {
      checkEncryption();
      const destination = file();
      const temporary = destination + ".tmp";
      writeFileSync(
        temporary,
        safeStorage.encryptString(JSON.stringify(tokens)),
        { mode: 0o600 },
      );
      renameSync(temporary, destination);
    },
    clear() {
      rmSync(file(), { force: true });
    },
  };
}

const catalogSchema = z.object({
  data: z.array(
    z.object({
      id: z.string().min(1),
      name: z.string().optional(),
      capabilities: z.array(z.string()),
      methods: z.array(z.string()),
      contextWindow: z.number().int().positive().nullish(),
    }),
  ),
});

export function createAiPassConnection({
  clientId,
  store,
  fetcher,
  openExternal,
  authorize = authorizeAiPass,
  now = Date.now,
}: {
  clientId?: string;
  store: TokenStore;
  fetcher: typeof fetch;
  openExternal: (url: string) => Promise<void>;
  authorize?: typeof authorizeAiPass;
  now?: () => number;
}) {
  let queue: Promise<unknown> = Promise.resolve();
  let modelCache: { models: LanguageModel[]; expiresAt: number } | undefined;
  const serialize = <T>(operation: () => Promise<T>) => {
    const result = queue.then(operation);
    queue = result.catch(() => {});
    return result;
  };
  const read = () => {
    const saved = store.read();
    return saved?.clientId === clientId ? saved : null;
  };
  const request = (route: string, options: RequestInit = {}) =>
    fetcher(AI_PASS_ORIGIN + route, {
      ...options,
      redirect: "error",
      signal: AbortSignal.timeout(12_000),
    });

  async function exchange(payload: Record<string, string>) {
    if (!clientId) throw cannotConnect();
    const response = await request("/oauth2/token", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...payload, clientId }),
    }).catch(() => {
      throw new DyadError("Could not reach AI Pass.", DyadErrorKind.External);
    });
    const data = await response.json().catch(() => null);
    if (!response.ok) {
      if (
        payload.grantType === "refresh_token" &&
        (response.status === 401 || data?.error === "invalid_grant")
      ) {
        store.clear();
      }
      throw new DyadError(
        "AI Pass authorization failed. Reconnect from Model Providers.",
        DyadErrorKind.Auth,
      );
    }
    const parsed = tokenResponse.safeParse(data);
    if (!parsed.success) {
      throw new DyadError(
        "AI Pass returned an invalid token response.",
        DyadErrorKind.External,
      );
    }
    const tokens = {
      clientId,
      access: parsed.data.access_token,
      refresh: parsed.data.refresh_token,
      expiresAt: now() + parsed.data.expires_in * 1000,
    };
    store.write(tokens);
    return tokens.access;
  }

  async function getModels(): Promise<LanguageModel[]> {
    if (!clientId || !read()) return [];
    if (modelCache && modelCache.expiresAt > now()) return modelCache.models;
    try {
      const response = await request(
        "/v1/models?capability=text&method=chat_completions",
      );
      if (!response.ok) throw new Error("AI Pass catalog unavailable");
      const { data } = catalogSchema.parse(await response.json());
      const models = data
        .filter(
          ({ capabilities, methods }) =>
            ["text", "streaming", "tools"].every((capability) =>
              capabilities.includes(capability),
            ) && methods.includes("chat_completions"),
        )
        .map(
          ({ id, name, contextWindow }): LanguageModel => ({
            apiName: id,
            displayName: name ?? id,
            contextWindow: contextWindow ?? undefined,
            type: "cloud",
          }),
        );
      modelCache = { models, expiresAt: now() + 300_000 };
      return models;
    } catch {
      return modelCache?.models ?? [];
    }
  }

  return {
    status() {
      if (!clientId)
        return { configured: false, connected: false, unreadable: false };
      try {
        return {
          configured: true,
          connected: Boolean(read()),
          unreadable: false,
        };
      } catch {
        return { configured: true, connected: false, unreadable: true };
      }
    },
    getModels,
    connect: () =>
      serialize(async () => {
        if (!clientId) throw cannotConnect();
        if (read()) return;
        store.checkEncryption();
        await authorize(clientId, openExternal, async (code, codeVerifier) => {
          await exchange({
            grantType: "authorization_code",
            code,
            codeVerifier,
            redirectUri: AI_PASS_REDIRECT,
          });
        });
      }),
    disconnect: () =>
      serialize(async () => {
        let saved: TokenRecord | null = null;
        try {
          saved = read();
        } catch {
          store.clear();
          modelCache = undefined;
          throw new DyadError(
            "Removed the unreadable connection. AI Pass token revocation could not be confirmed.",
            DyadErrorKind.External,
          );
        }
        store.clear();
        modelCache = undefined;
        if (!saved || !clientId) return;
        const responses = await Promise.allSettled(
          [saved.refresh, saved.access].map((token) =>
            request("/oauth2/revoke", {
              method: "POST",
              body: new URLSearchParams({ token, client_id: clientId }),
            }),
          ),
        );
        if (
          responses.some(
            (result) => result.status === "rejected" || !result.value.ok,
          )
        ) {
          throw new DyadError(
            "Disconnected locally. AI Pass token revocation could not be confirmed.",
            DyadErrorKind.External,
          );
        }
      }),
    async validateModel(model: string) {
      if (!(await getModels()).some(({ apiName }) => apiName === model)) {
        throw new DyadError(
          "Choose an available AI Pass model in Model Providers.",
          DyadErrorKind.Validation,
        );
      }
    },
    async fetchCompletion(
      input: RequestInfo | URL,
      init?: RequestInit,
    ): Promise<Response> {
      const url = AI_PASS_API + "/chat/completions";
      const fail = (message: string, statusCode?: number) =>
        new APICallError({
          url,
          message,
          statusCode,
          requestBodyValues: undefined,
          isRetryable: false,
        });
      if (String(input) !== url || init?.method !== "POST" || !clientId) {
        throw fail("Invalid AI Pass completion request.");
      }
      const { pending, access } = await serialize(async () => {
        init.signal?.throwIfAborted();
        const tokens = read();
        if (!tokens) throw cannotConnect();
        const access =
          tokens.expiresAt > now() + 30_000
            ? tokens.access
            : await exchange({
                grantType: "refresh_token",
                refreshToken: tokens.refresh,
              });
        init.signal?.throwIfAborted();
        const headers = new Headers(init.headers);
        headers.set("Authorization", `Bearer ${access}`);
        headers.set("X-AIPass-OAuth-Client-Id", clientId);
        const pending = fetcher(url, {
          ...init,
          headers,
          redirect: "error",
        }).catch(() => {
          init.signal?.throwIfAborted();
          throw fail("Could not reach AI Pass. Check your connection.");
        });
        return { pending, access };
      }).catch((error: unknown) => {
        init.signal?.throwIfAborted();
        throw fail(
          error instanceof DyadError
            ? error.message
            : "Could not authorize AI Pass.",
        );
      });
      const response = await pending;
      if (!response.ok) {
        await response.body?.cancel().catch(() => {});
        if (response.status === 401) {
          await serialize(async () => {
            if (read()?.access === access) store.clear();
          });
        }
        throw fail(
          response.status === 401
            ? "AI Pass authorization expired. Reconnect from Model Providers."
            : `AI Pass returned HTTP ${response.status}.`,
          response.status,
        );
      }
      return response;
    },
  };
}

let connection: ReturnType<typeof createAiPassConnection> | undefined;
declare const __VITE_AIPASS_CLIENT_ID__: string | undefined;

export function getAiPassConnection() {
  const packagedClientId =
    typeof __VITE_AIPASS_CLIENT_ID__ === "string"
      ? __VITE_AIPASS_CLIENT_ID__.trim()
      : undefined;
  return (connection ??= createAiPassConnection({
    clientId: process.env.AIPASS_CLIENT_ID?.trim() || packagedClientId,
    store: createEncryptedStore(),
    fetcher: (...args) => fetch(...args),
    openExternal: (url) => shell.openExternal(url),
  }));
}
