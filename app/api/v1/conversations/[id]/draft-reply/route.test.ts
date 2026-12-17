import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

import { generateDraftReply } from "@/lib/agent-engine/agent/draft-reply";
import { getRequestPool } from "@/lib/agent-engine/db/request-pool";
import { requireRole } from "@/lib/auth/require-role";
import { createClient } from "@/lib/supabase/server";

vi.mock("@/lib/agent-engine/agent/draft-reply", () => ({ generateDraftReply: vi.fn() }));
vi.mock("@/lib/agent-engine/db/request-pool", () => ({ getRequestPool: vi.fn() }));
vi.mock("@/lib/agent-engine/edge/crm/mcp-client", () => ({ crmEdgeConfigFromEnv: vi.fn(() => ({})) }));
vi.mock("@/lib/agent-engine/edge/llm/run-model-call", () => ({
  llmEdgeConfigFromEnv: vi.fn(() => ({})),
}));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/env", () => ({
  env: {
    NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:54321",
    SUPABASE_SERVICE_ROLE_KEY: "teste",
  },
}));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));

const ORG_ID = "22222222-2222-4222-8222-222222222222";
const CONVERSATION_ID = "33333333-3333-4333-8333-333333333333";
const CONTACT_ID = "44444444-4444-4444-8444-444444444444";
const CHANNEL_ID = "55555555-5555-4555-8555-555555555555";
const pool = { query: vi.fn() };

function supabaseDaConversa() {
  const chain = {
    select: vi.fn(() => chain),
    eq: vi.fn(() => chain),
    maybeSingle: vi.fn(async () => ({
      data: {
        id: CONVERSATION_ID,
        organization_id: ORG_ID,
        contact_id: CONTACT_ID,
        channel_session_id: CHANNEL_ID,
      },
      error: null,
    })),
  };
  return { from: vi.fn(() => chain) };
}

function request(body: unknown): NextRequest {
  return new NextRequest(`http://localhost/api/v1/conversations/${CONVERSATION_ID}/draft-reply`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

async function post(body: unknown) {
  const { POST } = await import("./route");
  return POST(request(body), { params: Promise.resolve({ id: CONVERSATION_ID }) });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(requireRole).mockResolvedValue({
    ok: true,
    user: { id: "user-1" },
    org: { orgId: ORG_ID, name: "Org", role: "agent" },
  } as never);
  vi.mocked(createClient).mockResolvedValue(supabaseDaConversa() as never);
  vi.mocked(getRequestPool).mockReturnValue(pool as never);
});

describe("POST /api/v1/conversations/:id/draft-reply", () => {
  it("encaminha mode=followup com ids resolvidos da conversa e devolve o rascunho", async () => {
    vi.mocked(generateDraftReply).mockResolvedValue({
      ok: true,
      draft: "Mensagem contextual para o projeto.",
    });

    const response = await post({ mode: "followup" });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(
      expect.objectContaining({ data: { draft: "Mensagem contextual para o projeto." } }),
    );
    expect(generateDraftReply).toHaveBeenCalledWith(
      pool,
      expect.anything(),
      expect.anything(),
      {
        tenantId: ORG_ID,
        leadId: CONTACT_ID,
        conversationId: CONVERSATION_ID,
        channelSessionId: CHANNEL_ID,
        mode: "followup",
      },
    );
  });

  it("áudio ainda não transcrito vira 422 explícito, sem texto fingindo contexto", async () => {
    vi.mocked(generateDraftReply).mockResolvedValue({ ok: false, reason: "untranscribed_audio" });

    const response = await post({ mode: "followup" });
    const body = (await response.json()) as { error: { code: string; message: string } };

    expect(response.status).toBe(422);
    expect(body.error.code).toBe("untranscribed_audio");
    expect(body.error.message).toContain("áudio recebido ainda não transcrito");
  });

  it("recusa modo desconhecido antes de consultar conversa ou chamar a IA", async () => {
    const response = await post({ mode: "automatico" });

    expect(response.status).toBe(400);
    expect(createClient).not.toHaveBeenCalled();
    expect(generateDraftReply).not.toHaveBeenCalled();
  });
});
