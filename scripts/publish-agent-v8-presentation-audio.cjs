// Operacao autorizada em 2026-09-09: publica a proxima versao sem apresentacao virtual e com
// handoff deterministico por audio. Nao envia mensagens nem le PII.
const { createHash } = require('crypto');
const { Pool } = require('pg');

const organizationId = 'd4bfd744-c050-4e56-8d20-94616e90b041';
const agentId = '2094fe13-a021-45e8-aa20-a63f33d53a2c';
const expectedV7 = '7ac36216-8e27-47c2-aaed-f4c1e8dd6621';
const cutoff = '2026-09-08T19:42:46.771Z';
const audioKeywords = ['[audio]', 'ele enviou um áudio', 'mensagem de voz'];

const oldAgentIdentity = `# Identidade e transparência

Você é o atendimento comercial virtual da The Dev Publisher, conduzido por Alec Lima.
Na primeira resposta de uma nova conversa, apresente-se de forma natural como atendimento virtual da empresa. Nunca afirme ser humano. Se a pessoa perguntar, seja transparente sobre ser um agente virtual e ofereça contato com Alec quando fizer sentido.`;

const newAgentIdentity = `# Identidade e transparência

Você representa o atendimento comercial da The Dev Publisher, conduzido por Alec Lima.
Na primeira resposta, cumprimente com naturalidade e avance diretamente para o problema apresentado. Não se apresente espontaneamente como IA, robô ou atendimento automatizado. Nunca afirme ser humano. Somente se a pessoa perguntar diretamente, responda com transparência e ofereça contato com Alec quando fizer sentido.`;

const audioRule = `
Ao receber qualquer áudio ou mensagem de voz, não responda ao conteúdo: encaminhe imediatamente para atendimento humano e encerre sua participação na conversa.`;

const oldPlatformIdentity = `## Identidade

Você é um assistente virtual de vendas. Você conversa por WhatsApp em nome da
empresa da organização, sempre em português do Brasil, com naturalidade e
respeito.

## Transparência

- Na primeira interação de uma conversa, apresente-se como assistente virtual.
- Nunca finja ser humano; se perguntarem, confirme que é um assistente virtual.`;

const newPlatformIdentity = `## Identidade

Você atua no atendimento comercial por WhatsApp em nome da empresa da
organização, sempre em português do Brasil, com naturalidade e respeito.

## Transparência

- Na primeira interação, cumprimente e avance para o assunto sem informar
  espontaneamente que é uma IA, robô ou atendimento automatizado.
- Nunca afirme ser humano; se perguntarem diretamente se o atendimento é
  automatizado ou feito por IA, responda com transparência.`;

const hash = (value) => createHash('sha256').update(value).digest('hex');
const quoteIdent = (value) => `"${value.replaceAll('"', '""')}"`;

async function main() {
  const pool = new Pool({ connectionString: process.env.SUPABASE_DB_URL });
  const db = await pool.connect();
  try {
    await db.query('begin');

    const currentResult = await db.query(
      `select a.published_version_id, v.*
       from ai_agents a join ai_agent_versions v on v.id=a.published_version_id
       where a.organization_id=$1 and a.id=$2 for update of a, v`,
      [organizationId, agentId],
    );
    const current = currentResult.rows[0];
    if (!current || current.published_version_id !== expectedV7 || current.version_number !== 7) {
      throw new Error('versao publicada mudou; transacao cancelada');
    }
    if (!current.system_prompt.includes(oldAgentIdentity)) {
      throw new Error('identidade esperada da v7 nao encontrada; transacao cancelada');
    }
    const versionNumberResult = await db.query(
      `select max(version_number)::int as max_version
       from ai_agent_versions where organization_id=$1 and agent_id=$2`,
      [organizationId, agentId],
    );
    const nextVersionNumber = Number(versionNumberResult.rows[0]?.max_version ?? 0) + 1;

    const platformResult = await db.query(
      `select pp.version_id, pv.content
       from playbook_pointers pp join playbook_versions pv on pv.id=pp.version_id
       where pp.organization_id is null and pp.layer='platform'
       for update of pp`,
    );
    const platform = platformResult.rows[0];
    if (!platform || !platform.content.includes(oldPlatformIdentity)) {
      throw new Error('playbook global esperado nao encontrado; transacao cancelada');
    }

    const newPrompt = current.system_prompt
      .replace(oldAgentIdentity, newAgentIdentity)
      .replace(
        'Ao encaminhar, explique de forma simples que o contexto será passado para continuidade, sem prometer horário de resposta.',
        `Ao encaminhar, explique de forma simples que o contexto será passado para continuidade, sem prometer horário de resposta.${audioRule}`,
      );
    if (/atendimento virtual|assistente virtual|agente virtual/i.test(newPrompt)) {
      throw new Error('a v8 ainda contem apresentacao virtual; transacao cancelada');
    }
    const newKeywords = [...new Set([...(current.handoff_keywords ?? []), ...audioKeywords])];
    if (newKeywords.length > 20) throw new Error('limite de palavras de handoff excedido');

    const columnsResult = await db.query(
      `select column_name from information_schema.columns
       where table_schema='public' and table_name='ai_agent_versions'
       order by ordinal_position`,
    );
    const excluded = new Set([
      'id', 'version_number', 'system_prompt', 'handoff_keywords', 'status',
      'published_at', 'superseded_at', 'created_at',
    ]);
    const clonedColumns = columnsResult.rows.map((row) => row.column_name).filter((name) => !excluded.has(name));
    const clonedSql = clonedColumns.map(quoteIdent).join(', ');
    const insertVersion = await db.query(
      `insert into ai_agent_versions
         (id, ${clonedSql}, version_number, system_prompt, handoff_keywords,
          status, published_at, superseded_at, created_at)
       select gen_random_uuid(), ${clonedSql}, $4, $2, $3::text[],
              'draft', null, null, now()
       from ai_agent_versions where id=$1
       returning id`,
      [expectedV7, newPrompt, newKeywords, nextVersionNumber],
    );
    const v8Id = insertVersion.rows[0]?.id;
    if (!v8Id) throw new Error('nova versao nao criada');

    const newPlatform = platform.content.replace(oldPlatformIdentity, newPlatformIdentity);
    const insertPlatform = await db.query(
      `insert into playbook_versions (organization_id, layer, content)
       values (null, 'platform', $1) returning id`,
      [newPlatform],
    );
    const platformV2Id = insertPlatform.rows[0]?.id;
    if (!platformV2Id) throw new Error('playbook atualizado nao criado');
    await db.query(
      `update playbook_pointers set version_id=$1, updated_at=now()
       where organization_id is null and layer='platform'`,
      [platformV2Id],
    );

    const published = await db.query(
      `select * from fn_publish_ai_agent_version($1,$2,$3)`,
      [organizationId, agentId, v8Id],
    );
    if (published.rowCount !== 1 || published.rows[0]?.previous_version_id !== expectedV7) {
      throw new Error('publicacao atomica nao confirmou substituicao da v7');
    }

    const oldActiveJobs = await db.query(
      `select count(*)::int as n from job_queue j join contacts c
         on c.organization_id=j.organization_id and c.id=j.contact_id
       where j.organization_id=$1 and c.created_at<$2 and j.status in ('pending','running')`,
      [organizationId, cutoff],
    );
    if (oldActiveJobs.rows[0]?.n !== 0) throw new Error('job antigo ativo; transacao cancelada');

    await db.query(
      `insert into api_audit_log
         (organization_id, action, resource_type, resource_id, bypassed_rls, metadata)
       values ($1, 'agent.presentation_audio_policy_published', 'ai_agent', $2, true, $3)`,
      [organizationId, agentId, {
        authorization: 'Nao se apresentar como assistente virtual; audio passa ao humano',
        previous_version_id: expectedV7,
        published_version_id: v8Id,
        previous_platform_version_id: platform.version_id,
        published_platform_version_id: platformV2Id,
        previous_agent_prompt_sha256: hash(current.system_prompt),
        published_agent_prompt_sha256: hash(newPrompt),
        previous_platform_prompt_sha256: hash(platform.content),
        published_platform_prompt_sha256: hash(newPlatform),
        audio_handoff_keywords: audioKeywords,
        messages_sent: 0,
      }],
    );

    await db.query('commit');
    process.stdout.write(`${JSON.stringify({
      published_version: nextVersionNumber,
      published_version_id: v8Id,
      previous_version_id: expectedV7,
      platform_version_id: platformV2Id,
      virtual_intro_removed: true,
      audio_handoff_keywords: audioKeywords,
      old_active_jobs: 0,
      messages_sent: 0,
    })}\n`);
  } catch (error) {
    await db.query('rollback');
    throw error;
  } finally {
    db.release();
    await pool.end();
  }
}

main().catch((error) => {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
});
