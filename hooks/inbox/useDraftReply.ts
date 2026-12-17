"use client";
import { useMutation } from "@tanstack/react-query";
import { apiClient } from "@/lib/api/client";
import { showApiError } from "@/components/feedback/ApiErrorToast";

/** Onda 5.1: rascunho sob demanda gerado pelo agente publicado da org (sem enviar). */
export function useDraftReply() {
  return useMutation({
    mutationFn: async (input: { conversationId: string; mode: "reply" | "followup" }) =>
      apiClient.post<{ data: { draft: string } }>(
        `/api/v1/conversations/${input.conversationId}/draft-reply`,
        { mode: input.mode },
        {
          // A geracao real leva dezenas de segundos em historicos longos.
          // Nao repetir: esta rota chama o modelo e ainda nao tem idempotencia
          // server-side, entao retry por timeout multiplica custo sem ajudar.
          timeoutMs: 90_000,
          maxAttempts: 1,
        },
      ),
    onError: showApiError,
  });
}
