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

### Atualização 29/11 ~20h
- PRODUÇÃO publicada com: portão da verdade, máquina de estados, catálogo de capacidades, monitor, vigia /healthz + rollback, versão automática da interface (ac20e7d).
- Catálogo em produção: FUNCIONAL powershell, arquivos, processos, abrir_aplicativos, tela, mouse_teclado (após correção), omniroute, modelo_cerebro (2/4 modelos ok; gemini-3.5-flash com cota esgotada; glm lento), claude_code, claude_gratis, codex, tailscale, voz, playwright, ffmpeg/yt-dlp, python, git. FALHOU: notificacoes (0 aparelhos inscritos — depende da CEO tocar "Ativar notificações").
- INCIDENTE: o 1º teste de teclado digitou "gui-ok-3806" na caixa de mensagem da sessão "line stickers" do app Claude (janela em primeiro plano). Nada foi enviado; limpei e conferi por captura de tela. Correção estrutural: teclado_digitar/teclado_teclas exigem o título da janela alvo e recusam se outra estiver na frente; o teste só digita com a janela certa confirmada.
- Codex: teste E (tarefa real criada pelo Gestor) enviada→recebida→executando→validação→concluída. Pendência antiga "fluxo do Codex não re-testado" RESOLVIDA.
- Automação "Monitoramento Stickers LINE": trocada de tarefa Claude Code a cada hora (gastava cota e "passava" só com Test-Path) para script python determinístico (0 tokens).
- Autodesenvolvimento real em andamento: ad_mx1q5idqn2zrv (mostrar versão na tela inicial), pedido feito pelo chat do próprio Gestor.

## 30/11/2026 — Continuidade com execução delegada (Advisor Strategy)
| Etapa | Requisito | Executor | Estado | Evidência | Próxima ação |
|---|---|---|---|---|---|
| 1 Limpeza | §23 segurança | supervisor (scripts) | COMPROVADO | instância 3778 (pid 10404) encerrada; aparelho d_mx1pkda6196ah "Teste de aceitação (Claude)" revogado → API devolve 401; 1 vigia, 1 servidor, 1 OmniRoute; 8082 desligada | — |
| 2 OmniRoute | §19 roteamento | — (leitura de logs) | COMPROVADO (limite real) | combo "gratis" (prioridade: gemini-3.5-flash → glm-5.3 → minimax-m3.1 → flash-lite); 29/11 11:24:00 gemini-3.5-flash HTTP 429 → mesma requisição atendida por glm-5.3 HTTP 200 (call_logs ~/.omniroute/storage.sqlite); request_cost_ledger: 0 lançamentos (sem cobrança); provedores: gemini, nvidia, groq (chaves gratuitas) | teste controlado de 429 no executor |
| 3 Delegação | §5/§10 | supervisor | EM ANDAMENTO | autodev aceita executor (padrão claude_gratis), POST /api/gestor/autodesenvolvimento (backups *.bak-executor) | validar integridade, publicar, delegar Etapa 4 ao claude_gratis |
| 3 Delegação | §5/§10 | claude_gratis via autodev | EM EXECUÇÃO | ad_mx2nh0kgavsb3 / t_mx2nh39tocl9k (Etapa 4A: checkpoints, briefing, interrupção): fila→enviada→recebida (sessão 64442b1a)→executando; canal do supervisor = aparelho "Supervisor Claude Pro (delegação)" (revogar no fim) | aguardar validação independente |
| P1 Voz "preparando" | §13 | supervisor (diagnóstico) | NÃO REPRODUZIDO | c5add23: WS /ws/voz pronto a frio em 7,8 s, morno em 7 ms. Risco no código: warmEngines() nunca rejeita se o worker ASR sair durante a carga (exit só zera asrReady) e start() não tem tempo limite → sessão presa em "preparando" | delegar correção (rejeitar no exit + limite de 60 s com erro claro) |
| 3+4A Delegação + checkpoints | §5/§10/§22 | claude_gratis (implementou) / supervisor (validou) | COMPROVADO | t_mx2nh39tocl9k concluída 11:41 (≈11 min, 1 tentativa): commit 89af44a (db.js tabela task_checkpoints + coluna briefing; tasks.js checkpoint/listCheckpoints/buildPrompt/interromperTarefa; rotas GET /tarefas/:id/checkpoints e POST /tarefas/:id/interromper; scripts/teste-checkpoints.mjs). Validação independente do supervisor: teste-checkpoints 4/4 PASSOU (código 0); integridade 46 OK; publicação automática 332a135 com validada:true; rota nova respondendo em produção | Etapa 4B + Etapa 5 |
| 4B + 5 Independência | §5/§22 | claude_gratis | EM EXECUÇÃO | ad_mx2nyvrnz8vyt / t_mx2nyxk9m2l8i (sem progresso, troca de executor, conflito de arquivos); roteiro etapa5 interrompe no 1º checkpoint e mede retomada → evidencias/resultado-etapa5-independencia.json | validar |
| 4B + 5 Independência | §5/§10/§22 | claude_gratis (implementou) / Gestor (retomou) / supervisor (validou) | COMPROVADO | t_mx2nyxk9m2l8i: interrompida 11:49:14 por roteiro; Gestor retomou sozinho em 20 s (tentativa 2, mesma sessão); concluída 12:29 com 4 checkpoints. teste-sem-progresso 6/6, teste-checkpoints 4/4 (rodados pelo supervisor). Publicação b31bd3b validada:true, healthz OK. Fora do escopo declarado: gestor/pc.js +onSpawn (2 linhas, necessário para matar tarefas powershell). Evidência: evidencias/resultado-etapa5-independencia.json |
| P1 Voz "preparando" | §14 | claude_gratis (implementou) / supervisor (validou) | COMPROVADO (automatizado) | t_mx2pnrc964at8 concluída em 1 tentativa. voice.js: exit do worker ASR rejeita carga pendente; prepararComLimite (60 s, GESTOR_VOZ_PREPARO_MS) descarta motor travado para nova tentativa; sessão volta a "ouvindo" no erro. teste-voz-preparo 3/3 (supervisor). Publicação 88bf4ab validada:true. WS produção: ready 6767 ms a frio, 8 ms aquecido. Pendente: teste auditivo no iPhone. |
