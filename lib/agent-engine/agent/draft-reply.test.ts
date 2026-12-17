import { describe, expect, it, vi, beforeEach } from "vitest";

import { generateDraftReply } from "./draft-reply";
import { loadPublishedAgentConfig, type PublishedAgentConfig } from "./agent-config";
import { getLeadContext, type LeadContextResult } from "../edge/crm/get-lead-context";
import { runModelCall } from "../edge/llm/run-model-call";

vi.mock("./agent-config", () => ({ loadPublishedAgentConfig: vi.fn() }));
vi.mock("../edge/crm/get-lead-context", () => ({ getLeadContext: vi.fn() }));
vi.mock("../edge/llm/run-model-call", () => ({ runModelCall: vi.fn() }));

const mockLoadAgent = vi.mocked(loadPublishedAgentConfig);
const mockGetLeadContext = vi.mocked(getLeadContext);
const mockRunModelCall = vi.mocked(runModelCall);

const queryMock = vi.fn();
const db = { query: queryMock } as never;
const llmCfg = {} as never;
const crmCfg = {} as never;

const input = {
  tenantId: "org-1",
  leadId: "contact-1",
  conversationId: "conv-1",
  channelSessionId: "session-1",
};

const AGENT: PublishedAgentConfig = {
  agentId: "agent-1",
  versionId: "version-1",
  agentName: "Bot Deskcomm",
  systemPrompt: "Você é a vendedora da loja X.",
  provider: "anthropic",
  model: "claude-sonnet-4-6",
  credentialId: "cred-1",
  maxSteps: 8,
  historyMessageWindow: 20,
  historyTokenWindow: 1000,
  handoffKeywords: [],
  handoffToolEnabled: false,
  splitMessages: false,
  splitMaxChars: 400,
  multimodalInput: false,
  casesEnabled: false,
  toolIds: [],
  activeKbVersionId: null,
  ragTopK: 5,
  ragSimilarityThreshold: 0.72,
  versionCreatedBy: null,
  operatorEnabled: false,
  operatorModel: null,
  operatorToolIds: [], pipelineIds: [],
  agentCreatedBy: null,
};

function contextResult(overrides: Partial<LeadContextResult & { ok: true }> = {}): LeadContextResult {
  return {
    ok: true,
    tokenCount: 42,
    lgpd: {
      isAnonymized: false,
      isProspecting: false,
      legalBasis: { basis: null, legalBasisRef: null, consentGranted: false, dataOrigin: "whatsapp" },
    },
    context: {
      lead_id: input.leadId,
      contact: { name: "Rafael", phone: "+551199", email: null, tags: [], is_blocked: false },
      conversation_id: input.conversationId,
      last_human_decision: null,
      messages: [
        { direction: "inbound", body: "Oi, quero saber o preço do produto X.", sent_at: "2026-07-22T10:00:00Z" },
      ],
    },
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  queryMock.mockResolvedValue({ rows: [{ has_untranscribed_audio: false }] });
});

describe("generateDraftReply", () => {
  it("agente publicado + contexto com histórico → chama runModelCall SEM tools/maxSteps e retorna o rascunho", async () => {
    mockLoadAgent.mockResolvedValue(AGENT);
    mockGetLeadContext.mockResolvedValue(contextResult());
    mockRunModelCall.mockResolvedValue({
      result: { text: "  Olá! O produto X custa R$ 99,90.  " },
      callId: "call-1",
      provider: "anthropic",
      model: "claude-sonnet-4-6",
      usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 },
      costCents: 1,
      latencyMs: 1,
    } as never);

    const result = await generateDraftReply(db, llmCfg, crmCfg, input);

    expect(result).toEqual({ ok: true, draft: "Olá! O produto X custa R$ 99,90." });
    expect(mockRunModelCall).toHaveBeenCalledTimes(1);
    const call = mockRunModelCall.mock.calls[0]!;
    const runInput = call[2];
    expect(runInput.purpose).toBe("draft_suggestion");
    expect(runInput.tenantId).toBe(input.tenantId);
    expect(runInput.leadId).toBe(input.leadId);
    expect(runInput).not.toHaveProperty("tools");
    expect(runInput).not.toHaveProperty("maxSteps");
  });

  it("sem agente publicado → no_agent, sem chamar runModelCall", async () => {
    mockLoadAgent.mockResolvedValue(null);

    const result = await generateDraftReply(db, llmCfg, crmCfg, input);

    expect(result).toEqual({ ok: false, reason: "no_agent" });
    expect(mockGetLeadContext).not.toHaveBeenCalled();
    expect(mockRunModelCall).not.toHaveBeenCalled();
  });

  it("contato bloqueado → blocked, sem chamar runModelCall", async () => {
    mockLoadAgent.mockResolvedValue(AGENT);
    mockGetLeadContext.mockResolvedValue(
      contextResult({
        context: {
          lead_id: input.leadId,
          contact: { name: "Rafael", phone: null, email: null, tags: [], is_blocked: true },
          conversation_id: input.conversationId,
          last_human_decision: null,
          messages: [],
        },
      }),
    );

    const result = await generateDraftReply(db, llmCfg, crmCfg, input);

    expect(result).toEqual({ ok: false, reason: "blocked" });
    expect(mockRunModelCall).not.toHaveBeenCalled();
  });

  it("contato anonimizado (lgpd.isAnonymized) → blocked, sem chamar runModelCall", async () => {
    mockLoadAgent.mockResolvedValue(AGENT);
    mockGetLeadContext.mockResolvedValue(
      contextResult({
        lgpd: {
          isAnonymized: true,
          isProspecting: false,
          legalBasis: { basis: null, legalBasisRef: null, consentGranted: false, dataOrigin: "whatsapp" },
        },
      }),
    );

    const result = await generateDraftReply(db, llmCfg, crmCfg, input);

    expect(result).toEqual({ ok: false, reason: "blocked" });
    expect(mockRunModelCall).not.toHaveBeenCalled();
  });

  it("erro de leitura do CRM (getLeadContext ok:false) → error, não blocked, sem chamar runModelCall", async () => {
    mockLoadAgent.mockResolvedValue(AGENT);
    mockGetLeadContext.mockResolvedValue({ ok: false, reason: "crm_unavailable" } as never);

    const result = await generateDraftReply(db, llmCfg, crmCfg, input);

    expect(result).toEqual({ ok: false, reason: "error" });
    expect(mockRunModelCall).not.toHaveBeenCalled();
  });

  it("histórico vazio (sem mensagens) → empty, sem chamar runModelCall", async () => {
    mockLoadAgent.mockResolvedValue(AGENT);
    mockGetLeadContext.mockResolvedValue(
      contextResult({
        context: {
          lead_id: input.leadId,
          contact: { name: "Rafael", phone: null, email: null, tags: [], is_blocked: false },
          conversation_id: input.conversationId,
          last_human_decision: null,
          messages: [],
        },
      }),
    );

    const result = await generateDraftReply(db, llmCfg, crmCfg, input);

    expect(result).toEqual({ ok: false, reason: "empty" });
    expect(mockRunModelCall).not.toHaveBeenCalled();
  });

  it("result.text vazio/whitespace → empty", async () => {
    mockLoadAgent.mockResolvedValue(AGENT);
    mockGetLeadContext.mockResolvedValue(contextResult());
    mockRunModelCall.mockResolvedValue({
      result: { text: "   " },
      callId: "call-1",
      provider: "anthropic",
      model: "claude-sonnet-4-6",
      usage: { inputTokens: 1, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
      costCents: 1,
      latencyMs: 1,
    } as never);

    const result = await generateDraftReply(db, llmCfg, crmCfg, input);

    expect(result).toEqual({ ok: false, reason: "empty" });
  });

  it("follow-up lê histórico ampliado e exige detalhe concreto sem envio automático", async () => {
    mockLoadAgent.mockResolvedValue(AGENT);
    mockGetLeadContext.mockResolvedValue(
      contextResult({
        context: {
          lead_id: input.leadId,
          contact: { name: "Rafael", phone: null, email: null, tags: [], is_blocked: false },
          conversation_id: input.conversationId,
          last_human_decision: null,
          messages: [
            {
              direction: "inbound",
              body: "[Conteúdo derivado de um áudio recebido]\nQuero um portal de notícias com rádio.",
              sent_at: "2026-07-22T10:00:00Z",
            },
            {
              direction: "outbound",
              body: "Vou preparar a proposta do portal.",
              sent_at: "2026-07-22T10:05:00Z",
            },
          ],
        },
      }),
    );
    mockRunModelCall.mockResolvedValue({
      result: {
        text:
          "[[ANCORA: portal de notícias com rádio]]\n" +
          "Rafael, ainda faz sentido retomarmos o portal de notícias com rádio?",
      },
      callId: "call-followup",
      provider: "anthropic",
      model: "claude-sonnet-4-6",
      usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 },
      costCents: 1,
      latencyMs: 1,
    } as never);

    const result = await generateDraftReply(db, llmCfg, crmCfg, { ...input, mode: "followup" });

    expect(result).toEqual({
      ok: true,
      draft: "Rafael, ainda faz sentido retomarmos o portal de notícias com rádio?",
    });
    expect(mockGetLeadContext).toHaveBeenCalledWith(
      db,
      crmCfg,
      expect.objectContaining({ conversationId: input.conversationId }),
      { historyLimit: 120, maxTokens: 24_000 },
    );
    const runInput = mockRunModelCall.mock.calls[0]![2];
    expect(runInput.system).toContain("MODO RASCUNHO DE FOLLOW-UP CONTEXTUAL");
    expect(runInput.system).toContain("transcrição de áudio");
    expect(runInput.system).toContain("Nunca escreva uma retomada genérica");
    expect(runInput.system).toContain("ANCORA: expressão literal");
    expect(runInput.system).not.toContain(AGENT.systemPrompt);
    expect(runInput).not.toHaveProperty("tools");
    expect(runInput).not.toHaveProperty("maxSteps");
    expect(runInput.messages).toEqual(expect.arrayContaining([
      expect.objectContaining({ content: expect.stringContaining("portal de notícias com rádio") }),
    ]));
  });

  it("follow-up recusado pelo contexto não vira texto pronto para envio", async () => {
    mockLoadAgent.mockResolvedValue(AGENT);
    mockGetLeadContext.mockResolvedValue(contextResult());
    mockRunModelCall.mockResolvedValue({
      result: { text: "  [[NAO_RECOMENDADO]]  " },
      callId: "call-followup",
      provider: "anthropic",
      model: "claude-sonnet-4-6",
      usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 },
      costCents: 1,
      latencyMs: 1,
    } as never);

    const result = await generateDraftReply(db, llmCfg, crmCfg, { ...input, mode: "followup" });

    expect(result).toEqual({ ok: false, reason: "not_recommended" });
  });

  it("follow-up sem âncora literal comprovada não chega ao composer", async () => {
    mockLoadAgent.mockResolvedValue(AGENT);
    mockGetLeadContext.mockResolvedValue(contextResult());
    mockRunModelCall.mockResolvedValue({
      result: { text: "Oi Rafael, ainda tem interesse?" },
      callId: "call-generica",
      provider: "anthropic",
      model: "claude-sonnet-4-6",
      usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 },
      costCents: 1,
      latencyMs: 1,
    } as never);

    const result = await generateDraftReply(db, llmCfg, crmCfg, { ...input, mode: "followup" });

    expect(result).toEqual({ ok: false, reason: "not_contextual" });
  });

  it("follow-up não aceita âncora inventada ou ausente da mensagem recebida", async () => {
    mockLoadAgent.mockResolvedValue(AGENT);
    mockGetLeadContext.mockResolvedValue(contextResult());
    mockRunModelCall.mockResolvedValue({
      result: {
        text: "[[ANCORA: portal de notícias]]\nPodemos continuar o portal de notícias?",
      },
      callId: "call-inventada",
      provider: "anthropic",
      model: "claude-sonnet-4-6",
      usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 },
      costCents: 1,
      latencyMs: 1,
    } as never);

    const result = await generateDraftReply(db, llmCfg, crmCfg, { ...input, mode: "followup" });

    expect(result).toEqual({ ok: false, reason: "not_contextual" });
  });

  it("follow-up aceita pra/para sem perder a comprovação no histórico", async () => {
    mockLoadAgent.mockResolvedValue(AGENT);
    mockGetLeadContext.mockResolvedValue(
      contextResult({
        context: {
          lead_id: input.leadId,
          contact: { name: "AA", phone: null, email: null, tags: [], is_blocked: false },
          conversation_id: input.conversationId,
          last_human_decision: null,
          messages: [
            {
              direction: "inbound",
              body: "Vc tem algum modelo pra rádio fm",
              sent_at: "2026-09-01T11:31:07Z",
            },
          ],
        },
      }),
    );
    mockRunModelCall.mockResolvedValue({
      result: {
        text:
          "[[ANCORA: modelo pra rádio fm]]\n" +
          "Sobre o modelo para rádio FM, você já encontrou uma opção ou essa necessidade continua pendente?",
      },
      provider: "openai",
      model: "gpt-5-mini",
      usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 },
      costCents: 1,
      latencyMs: 1,
    } as never);

    const result = await generateDraftReply(db, llmCfg, crmCfg, { ...input, mode: "followup" });

    expect(result).toEqual({
      ok: true,
      draft:
        "Sobre o modelo para rádio FM, você já encontrou uma opção ou essa necessidade continua pendente?",
    });
    expect(mockRunModelCall).toHaveBeenCalledTimes(1);
  });

  it("follow-up aceita singular/plural simples mantendo os termos concretos", async () => {
    mockLoadAgent.mockResolvedValue(AGENT);
    mockGetLeadContext.mockResolvedValue(
      contextResult({
        context: {
          lead_id: input.leadId,
          contact: { name: "Tião", phone: null, email: null, tags: [], is_blocked: false },
          conversation_id: input.conversationId,
          last_human_decision: null,
          messages: [
            {
              direction: "inbound",
              body: "Quero aprender a colocar músicas na rádio.",
              sent_at: "2026-08-18T11:20:00Z",
            },
          ],
        },
      }),
    );
    mockRunModelCall.mockResolvedValue({
      result: {
        text:
          "[[ANCORA: colocar músicas na rádio]]\n" +
          "Sobre colocar música na rádio, você conseguiu resolver essa parte ou ela continua pendente?",
      },
      provider: "openai",
      model: "gpt-5-mini",
      usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 },
      costCents: 1,
      latencyMs: 1,
    } as never);

    const result = await generateDraftReply(db, llmCfg, crmCfg, { ...input, mode: "followup" });

    expect(result).toEqual({
      ok: true,
      draft:
        "Sobre colocar música na rádio, você conseguiu resolver essa parte ou ela continua pendente?",
    });
  });

  it("follow-up não usa o enquadramento técnico da transcrição como contexto comercial", async () => {
    mockLoadAgent.mockResolvedValue(AGENT);
    mockGetLeadContext.mockResolvedValue(
      contextResult({
        context: {
          lead_id: input.leadId,
          contact: { name: "Rafael", phone: null, email: null, tags: [], is_blocked: false },
          conversation_id: input.conversationId,
          last_human_decision: null,
          messages: [
            {
              direction: "inbound",
              type: "audio",
              body:
                "[Mídia do cliente: ele enviou um áudio e o sistema já processou o conteúdo pra você.]\n" +
                "Conteúdo: Quero um portal de notícias com rádio.",
              sent_at: "2026-07-22T10:00:00Z",
            },
          ],
        },
      }),
    );
    mockRunModelCall.mockResolvedValue({
      result: {
        text:
          "[[ANCORA: sistema já processou]]\n" +
          "Rafael, o sistema já processou. Podemos conversar?",
      },
      callId: "call-enquadramento",
      provider: "anthropic",
      model: "claude-sonnet-4-6",
      usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 },
      costCents: 1,
      latencyMs: 1,
    } as never);

    const result = await generateDraftReply(db, llmCfg, crmCfg, { ...input, mode: "followup" });

    expect(result).toEqual({ ok: false, reason: "not_contextual" });
  });

  it("follow-up rejeita fórmula genérica mesmo quando cita um assunto real", async () => {
    mockLoadAgent.mockResolvedValue(AGENT);
    mockGetLeadContext.mockResolvedValue(
      contextResult({
        context: {
          lead_id: input.leadId,
          contact: { name: "Rafael", phone: null, email: null, tags: [], is_blocked: false },
          conversation_id: input.conversationId,
          last_human_decision: null,
          messages: [
            {
              direction: "inbound",
              body: "Quero um portal de notícias com rádio.",
              sent_at: "2026-07-22T10:00:00Z",
            },
          ],
        },
      }),
    );
    mockRunModelCall.mockResolvedValue({
      result: {
        text:
          "[[ANCORA: portal de notícias com rádio]]\n" +
          "Rafael, passando para saber se ainda tem interesse no portal de notícias com rádio.",
      },
      callId: "call-formula",
      provider: "anthropic",
      model: "claude-sonnet-4-6",
      usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 },
      costCents: 1,
      latencyMs: 1,
    } as never);

    const result = await generateDraftReply(db, llmCfg, crmCfg, { ...input, mode: "followup" });

    expect(result).toEqual({ ok: false, reason: "not_contextual" });
  });

  it("follow-up não oferece atendimento presencial ou sessão remota", async () => {
    mockLoadAgent.mockResolvedValue(AGENT);
    mockGetLeadContext.mockResolvedValue(
      contextResult({
        context: {
          lead_id: input.leadId,
          contact: { name: "Tião", phone: null, email: null, tags: [], is_blocked: false },
          conversation_id: input.conversationId,
          last_human_decision: null,
          messages: [
            {
              direction: "inbound",
              body: "Quero migrar do Adobe para o OBS Studio.",
              sent_at: "2026-07-22T10:00:00Z",
            },
          ],
        },
      }),
    );
    mockRunModelCall.mockResolvedValue({
      result: {
        text:
          "[[ANCORA: migrar do Adobe para o OBS Studio]]\n" +
          "Você prefere atendimento presencial ou uma sessão remota para migrar do Adobe para o OBS Studio?",
      },
      callId: "call-modalidade-proibida",
      provider: "anthropic",
      model: "claude-sonnet-4-6",
      usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 },
      costCents: 1,
      latencyMs: 1,
    } as never);

    const result = await generateDraftReply(db, llmCfg, crmCfg, { ...input, mode: "followup" });

    expect(result).toEqual({ ok: false, reason: "not_contextual" });
    const runInput = mockRunModelCall.mock.calls[0]![2];
    expect(runInput.system).toContain("Não ofereça nem pergunte sobre atendimento presencial");
    expect(runInput.system).toContain("você conseguiu resolver essa parte");
  });

  it("follow-up refaz uma vez a saída recusada e aceita a correção contextual", async () => {
    mockLoadAgent.mockResolvedValue(AGENT);
    mockGetLeadContext.mockResolvedValue(
      contextResult({
        context: {
          lead_id: input.leadId,
          contact: { name: "Tião", phone: "+5511999999999", is_blocked: false },
          messages: [
            {
              id: "m-in-1",
              direction: "inbound",
              body: "não consigo operar o painel sozinho",
              message_type: "text",
              created_at: "2026-08-18T11:20:00.000Z",
            },
          ],
          recent_orders: [],
        },
      }),
    );
    mockRunModelCall
      .mockResolvedValueOnce({
        result: {
          text: "[[ANCORA: operar o painel sozinho]]\nPrefere atendimento presencial ou uma sessão remota?",
        },
        provider: "openai",
        model: "gpt-5-mini",
        usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 },
        costCents: 1,
        latencyMs: 1,
      } as never)
      .mockResolvedValueOnce({
        result: {
          text: "[[ANCORA: operar o painel sozinho]]\nTião, você conseguiu avançar para operar o painel sozinho ou essa necessidade continua pendente?",
        },
        provider: "openai",
        model: "gpt-5-mini",
        usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 },
        costCents: 1,
        latencyMs: 1,
      } as never);

    const result = await generateDraftReply(db, llmCfg, crmCfg, { ...input, mode: "followup" });

    expect(result).toEqual({
      ok: true,
      draft:
        "Tião, você conseguiu avançar para operar o painel sozinho ou essa necessidade continua pendente?",
    });
    expect(mockRunModelCall).toHaveBeenCalledTimes(2);
    expect(mockRunModelCall.mock.calls[1]?.[2].purpose).toBe("draft_suggestion_repair");
    expect(mockRunModelCall.mock.calls[1]?.[2].system).toContain("CORREÇÃO OBRIGATÓRIA");
    expect(mockRunModelCall.mock.calls[1]?.[2].system).not.toContain(AGENT.systemPrompt);
  });

  it("follow-up não ignora áudio recebido ainda sem transcrição", async () => {
    queryMock.mockResolvedValue({ rows: [{ has_untranscribed_audio: true }] });
    mockLoadAgent.mockResolvedValue(AGENT);
    mockGetLeadContext.mockResolvedValue(
      contextResult({
        context: {
          lead_id: input.leadId,
          contact: { name: "Rafael", phone: null, email: null, tags: [], is_blocked: false },
          conversation_id: input.conversationId,
          last_human_decision: null,
          messages: [
            {
              direction: "inbound",
              type: "audio",
              body: "[audio]",
              sent_at: "2026-07-22T10:00:00Z",
            },
            {
              direction: "outbound",
              body: "Vou verificar seu projeto.",
              sent_at: "2026-07-22T10:05:00Z",
            },
          ],
        },
      }),
    );

    const result = await generateDraftReply(db, llmCfg, crmCfg, { ...input, mode: "followup" });

    expect(result).toEqual({ ok: false, reason: "untranscribed_audio" });
    expect(queryMock).toHaveBeenCalledWith(
      expect.stringContaining("media_derived_text"),
      [input.tenantId, input.conversationId],
    );
    expect(mockRunModelCall).not.toHaveBeenCalled();
  });
});

describe("o rascunho conhece a decisão do vendedor", () => {
  /** O `system` que efetivamente foi ao modelo — é o que está sob nosso controle. */
  async function systemGerado(
    decisao: { action: string; decision: "approved" | "dismissed"; at: string } | null,
  ): Promise<string> {
    mockLoadAgent.mockResolvedValue(AGENT);
    const base = contextResult() as Extract<LeadContextResult, { ok: true }>;
    mockGetLeadContext.mockResolvedValue({
      ...base,
      context: { ...base.context, last_human_decision: decisao },
    });
    mockRunModelCall.mockResolvedValue({
      result: { text: "Claro! Segue o valor." },
      provider: "anthropic",
      model: "claude-sonnet-4-6",
      usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 },
      costCents: 1,
      latencyMs: 1,
    } as never);

    await generateDraftReply(db, llmCfg, crmCfg, input);
    const chamada = mockRunModelCall.mock.calls[0]?.[2] as { system: string };
    return chamada.system;
  }

  it("proposta DESCARTADA entra como instrução de NÃO repropor", async () => {
    // O caso que fecha a promessa da Wave 4: sem isto, o vendedor recusa uma
    // proposta, pede um rascunho, e o rascunho sugere o que ele acabou de negar
    // — escrito COMO ELE, sem disclosure. O botão "Ignorar" viraria mentira.
    const system = await systemGerado({
      action: "ligar para o Carlos amanhã",
      decision: "dismissed",
      at: "2026-07-25T10:00:00Z",
    });
    expect(system).toContain("DESCARTOU");
    expect(system).toContain("ligar para o Carlos amanhã");
    expect(system).toMatch(/NÃO sugira/i);
  });

  it("proposta APROVADA entra como instrução de APOIAR, não de substituir", async () => {
    const system = await systemGerado({
      action: "enviar a proposta revisada",
      decision: "approved",
      at: "2026-07-25T10:00:00Z",
    });
    expect(system).toContain("APROVOU");
    expect(system).toContain("enviar a proposta revisada");
  });

  it("sem decisão nenhuma o prompt NÃO ganha bloco vazio", async () => {
    // Um "[DECISÃO DO VENDEDOR]" sem conteúdo gastaria contexto e ensinaria o
    // modelo a preencher lacuna — pior que não dizer nada.
    const system = await systemGerado(null);
    expect(system).not.toContain("DECISÃO DO VENDEDOR");
    expect(system).toContain("[MODO RASCUNHO]");
  });
});
