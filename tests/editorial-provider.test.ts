import { afterEach, describe, expect, it, vi } from "vitest";
import { localEditorial } from "../src/main/editorial-provider";
import { editorialReplySchema } from "../src/shared/editorial";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("fournisseur éditorial", () => {
  it("signale une configuration absente sans requête réseau", async () => {
    vi.stubEnv("AFTER_DARK_OPENAI_API_KEY", "");
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    await expect(localEditorial("/dev/null/..")).rejects.toThrow("non configurée");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("utilise le point d’accès fixe, un schéma strict et propage l’annulation", async () => {
    vi.stubEnv("AFTER_DARK_OPENAI_API_KEY", "cle-de-test");
    const payload = { suggestions: [] };
    const fetch = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async () =>
      Response.json({ choices: [{ message: { content: JSON.stringify(payload) } }] }));
    vi.stubGlobal("fetch", fetch);
    const controller = new AbortController();
    const provider = await localEditorial(".", controller.signal);
    expect(editorialReplySchema.parse(await provider("{}", false))).toEqual(payload);
    const [[url, request]] = fetch.mock.calls;
    expect(url).toBe("https://api.openai.com/v1/chat/completions");
    expect(request).toMatchObject({ redirect: "error", headers: { Authorization: "Bearer cle-de-test" } });
    expect(JSON.parse(String(request.body))).toMatchObject({
      model: "gpt-4o-mini", store: false, max_completion_tokens: 2200,
      response_format: { type: "json_schema", json_schema: { strict: true, schema: { additionalProperties: false } } },
    });
    controller.abort();
    expect(request.signal?.aborted).toBe(true);
  });

  it.each([
    [{ finish_reason: "length", message: { content: '{"suggestions":[' } }, "truncated"],
    [{ finish_reason: "stop", message: { content: null } }, "missing_json"],
    [{ finish_reason: "stop", message: { content: "{invalide" } }, "invalid_json"],
    [{ finish_reason: "stop", message: { refusal: "Refus distant" } }, "provider_refusal"],
  ])("distingue une réponse inexploitable sans reprendre le contenu distant", async (choice, category) => {
    vi.stubEnv("AFTER_DARK_OPENAI_API_KEY", "cle-de-test");
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ choices: [choice] })));
    const provider = await localEditorial(".");
    await expect(provider("{}", false)).rejects.toMatchObject({ category, message: category });
  });

  it("renvoie une erreur de quota sans propager le contenu distant", async () => {
    vi.stubEnv("AFTER_DARK_OPENAI_API_KEY", "cle-de-test");
    const fetch = vi.fn(async () => new Response("données privées", { status: 429 }));
    vi.stubGlobal("fetch", fetch);
    const provider = await localEditorial(".");
    await expect(provider("{}", false)).rejects.toThrow("Le quota OpenAI est atteint");
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
