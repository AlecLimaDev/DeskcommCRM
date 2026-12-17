// Teste controlado: chama o modelo sem contato/conversa e nunca envia WhatsApp.
import pg from 'pg';

import { loadEnv } from '@/lib/agent-engine/env';
import { loadPublishedAgentConfig } from '@/lib/agent-engine/agent/agent-config';
import { loadPlaybook } from '@/lib/agent-engine/agent/playbook';
import { llmEdgeConfigFromEnv, runModelCall } from '@/lib/agent-engine/edge/llm/run-model-call';

const organizationId = 'd4bfd744-c050-4e56-8d20-94616e90b041';
const channelId = '529752f1-f059-4e9f-b387-9b3b7583d98d';
const expectedVersion = 9;
const forbiddenIntroduction = /assistente virtual|atendimento virtual|agente virtual|sou (uma )?ia|sou (um )?rob[oô]/i;

const env = loadEnv();
const pool = new pg.Pool({ connectionString: env.SUPABASE_DB_URL });

async function main(): Promise<void> {
try {
  const agent = await loadPublishedAgentConfig(pool, organizationId, channelId);
  if (!agent) throw new Error('agente publicado nao encontrado');
  const version = await pool.query<{ version_number: number }>(
    'select version_number from ai_agent_versions where id=$1',
    [agent.versionId],
  );
  if (version.rows[0]?.version_number !== expectedVersion) throw new Error('v9 nao esta publicada');

  const playbook = await loadPlaybook(pool, organizationId, { agentLayer: agent.systemPrompt });
  const tested = await runModelCall(pool, llmEdgeConfigFromEnv(env), {
    tenantId: organizationId,
    purpose: 'connection_test',
    system: playbook.prompt,
    messages: [{ role: 'user', content: 'Olá! Já identifiquei um problema na empresa e quero iniciar o diagnóstico.' }],
    model: agent.model,
    llmOverride: { provider: agent.provider, credentialId: agent.credentialId },
    maxSteps: 1,
  });
  const response = tested.result.text.trim();
  if (!response) throw new Error('modelo devolveu resposta vazia');
  if (forbiddenIntroduction.test(response)) throw new Error('modelo ainda se apresentou como virtual');

  const keywords = agent.handoffKeywords.map((value) => value.toLowerCase());
  const audioSignals = [
    '[audio]',
    '[Mídia do cliente: ele enviou um áudio e o sistema já processou o conteúdo pra você.]',
    '🎤 Mensagem de voz',
  ];
  const audioHandoffCovered = audioSignals.every((signal) =>
    keywords.some((keyword) => signal.toLowerCase().includes(keyword)),
  );
  if (!audioHandoffCovered) throw new Error('um formato de audio nao esta coberto pelo handoff');

  process.stdout.write(`${JSON.stringify({
    version: expectedVersion,
    version_id: agent.versionId,
    response,
    virtual_introduction: false,
    audio_formats_covered: audioSignals.length,
    audio_handoff_before_model: true,
    messages_sent: 0,
    llm_call_id: tested.callId,
    cost_cents: tested.costCents,
  }, null, 2)}\n`);
} finally {
  await pool.end();
}
}

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
