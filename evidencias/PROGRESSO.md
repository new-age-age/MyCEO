# Evolução do Gestor — registro de progresso (retomada)
Prompt mestre recebido em 29/11/2026. Versão estável marcada: tag git `versao-estavel-antes-evolucao`.

## Auditoria (Fase 1)
- Causa raiz das execuções fictícias:
  1. brain.js transmitia o texto do modelo direto para tela/voz (onText) sem nenhuma conferência no backend.
  2. Fallback "Pronto." quando o modelo não escrevia nada (afirmação sem base).
  3. Instrução de voz "diga o que vai fazer antes" + modelos leves → dizem "mandei pro Claude" sem chamar tarefa_criar.
  4. tasks.js: revisor por LLM podia aprovar sem verificação objetiva nem arquivos alterados (só pela palavra do executor).
  5. Faltavam estados enviada/recebida/aguardando_modelo/nao_confirmada; limite de uso do Claude virava "falhou".

## Status por fase
(atualizado ao longo do trabalho)

### Fase 2 — Correção estrutural: VERIFICADO E FUNCIONAL (29/11)
- gestor/verdade.js: portão no backend — cada frase do modelo só chega à tela/voz se houver evidência (ferramenta OK no turno ou tarefa no estado certo). Afirmação sem prova é bloqueada, auditada (audit: afirmacao_bloqueada) e o modelo é cobrado a executar ou admitir. Fim do "Pronto." inventado.
- tasks.js: máquina de estados com transições permitidas só pelo backend (fila, aguardando_execucao, enviada, recebida, executando, aguardando, aguardando_modelo, verificando, concluida, nao_confirmada, falhou, bloqueada, cancelada, interrompida). Transição inválida é recusada e auditada.
- Evidências por tarefa (coluna evidencias JSON): envio (bytes+sha256), recebimento (evento do executor), pid/código de saída, comandos, arquivos alterados com sha256, validação, resultado da validação.
- Conclusão só com código 0 + verificação objetiva OK + revisor de acordo. Sem verificação → nao_confirmada. Conflito → nao_confirmada.
- Limite de uso do Claude Pro → aguardando_modelo e troca automática para claude_gratis (Claude Code + OmniRoute "gratis").
- arquivo_escrever: relê do disco e confere sha256.
- Testes: evidencias/teste-negativo-verdade.mjs 8/8; evidencias/teste-estados-tarefas.mjs 4/4 (resultados em evidencias/resultado-*.json).
- Defeitos achados pelos testes e corrigidos: variável evid sombreada (tarefas presas em verificando); claude_gratis sem tempo-limite (morto na hora).
- Pendente: publicar em produção (reiniciar 3777) — feito após o vigia.

### Fase 3/6 — Catálogo de capacidades e monitor: IMPLEMENTADO, falta teste em produção
- gestor/capacidades.js (19 capacidades com teste real), ferramenta "capacidades", resumo no prompt, rotas /api/gestor/capacidades, monitor a cada 3 min sem IA.
- Desktop Commander (RDC) está configurado mas DESLIGADO no Gestor (enabled ausente): o Gestor NÃO tem o acesso RDC do ChatGPT; usa ferramentas próprias equivalentes (pc.js).
- Hardware: i5-6400 4 núcleos, 15,9 GB RAM, sem GPU dedicada (Intel HD 530), C: 794 GB livres.
