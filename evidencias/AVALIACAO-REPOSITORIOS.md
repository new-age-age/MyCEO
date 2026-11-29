# Avaliação de repositórios e ferramentas — 29/11/2026

Licença, data do último commit e estrelas foram conferidas na API pública do GitHub em 29/11/2026.
Hardware: Intel i5-6400, 4 núcleos, 15,9 GB de RAM, sem GPU dedicada (só a Intel HD 530), Windows 10 Home.

Valores possíveis na coluna "Situação":
- **INTEGRADO E TESTADO:** passou por um teste real, disparado a partir do próprio Gestor.
- **JÁ COBERTO:** a capacidade já existe com outra ferramenta, que foi testada.
- **NÃO INSTALADO:** a justificativa está na tabela.

## Já em uso pelo Gestor (comprovado)

| Ferramenta | Licença | Situação | Evidência |
|---|---|---|---|
| Claude Code (anthropics/claude-code) | proprietária, assinatura existente | INTEGRADO E TESTADO (executor `claude`) | catálogo `claude_code` (logado via claude.ai); autodesenvolvimento real ad_mx1q5idqn2zrv |
| Free Claude Code (Alishahryar1/free-claude-code) | NOASSERTION (sem licença declarada) | instalado em ~/tools/free-claude-code, proxy FCC na porta 8082 **DESLIGADO** em 29/11; o Gestor usa a rota equivalente pelo OmniRoute | executor `claude_gratis`: teste C (arquivo criado e validado) e teste D |
| OmniRoute (roteador de modelos gratuitos, `npm omniroute` 3.8.53) | (pacote npm) | INTEGRADO E TESTADO; o vigia religa se cair | catálogo `omniroute` e `modelo_cerebro` (mede cada modelo); teste em que foi desligado e religado sozinho |
| Codex CLI (ChatGPT Plus) | Apache-2.0 | INTEGRADO (executor `codex`, logado com ChatGPT) — é o **canal autorizado** com o ChatGPT | catálogo `codex` (Logged in using ChatGPT); teste de tarefa real: ver PROGRESSO.md |
| Agency Agents (msitarzewski/agency-agents) | MIT | INTEGRADO: 283 especialidades indexadas (busca FTS) e carregadas por assunto | log de inicialização "283 competências"; ferramenta `competencias_buscar` |
| Playwright (microsoft/playwright) | Apache-2.0 | INTEGRADO E TESTADO (Chromium) | catálogo `navegador_playwright`: abriu o Chromium e leu a página em 1,4 s |
| sherpa-onnx (k2-fsa/sherpa-onnx): VAD Silero + ASR Parakeet + TTS Piper | Apache-2.0 | INTEGRADO E TESTADO (voz local, CPU) | catálogo `voz`: sintetizou 1,8 s de áudio em 0,2 s, 0 amostras saturadas |
| Tailscale | BSD-3 (cliente) | INTEGRADO E TESTADO (acesso privado, sem expor portas) | catálogo `tailscale`: Running, serve 443 → 127.0.0.1:3777 (só na tailnet) |
| Graphify / RTK / Token Optimizer / claude-mem | MIT / — / — / — | instalados para o Claude Code desta máquina (otimização de tokens do desenvolvimento); não são necessários dentro do Gestor | `graphify 0.9.108`, `rtk 0.44.2` |

## Avaliados e NÃO instalados (com justificativa)

| Repositório | Licença | Decisão | Motivo |
|---|---|---|---|
| microsoft/UFO (UFO²/UFO³) | MIT | não instalado agora | Precisa de um modelo de visão poderoso (GPT-4o/Azure) a cada passo. Isso gasta muitos tokens e a qualidade cai com modelos gratuitos. Também pesa em RAM (Python + UI Automation). O Gestor já tem captura de tela, mouse e teclado testados, e o Claude Code cobre a automação com código. Candidato futuro se surgir um app sem alternativa estruturada. |
| langchain-ai/langgraph e langgraphjs | MIT | não instalado | Os papéis de estado, checkpoint, persistência e retomada já são cumpridos pela fila SQLite, pela máquina de estados, pela retomada após reinício e pelas automações. Instalar seria redundante, com o risco de duas fontes de verdade sobre o estado das tarefas. |
| microsoft/playwright-mcp | Apache-2.0 | não instalado no Gestor | Cada ferramenta MCP entra no prompt e gasta tokens. O Playwright direto (scripts e Claude Code) é mais barato e já foi testado. |
| browser-use/browser-use | MIT | não instalado | Precisa de um modelo de visão a cada passo, com o mesmo custo de tokens do UFO, e é redundante com o Playwright + Claude Code. |
| OpenInterpreter/open-interpreter | o repositório foi movido (a API retornou "Moved Permanently") | não instalado | Redundante: o Gestor já executa PowerShell e Python e delega ao Claude Code ou ao Codex. |
| livekit/livekit + livekit/agents | Apache-2.0 | não instalado | Exige um servidor SFU/WebRTC à parte e mais um processo pesado. A conversa contínua já funciona por WebSocket próprio, com VAD, transcrição em fluxo e interrupção (barge-in), sem custo por minuto. |
| SYSTRAN/faster-whisper | MIT | não instalado | Sem GPU, o Whisper é mais lento que o Parakeet (sherpa-onnx) para transcrição em tempo real em português. A transcrição atual leva cerca de 0,5 a 1,0 s. |
| ggml-org/whisper.cpp | MIT | não instalado | Mesmo motivo. Fica como alternativa se a qualidade do Parakeet em pt-BR for insuficiente com a sua voz real. |
| rhasspy/piper | MIT, **ARQUIVADO** em 2025 | substituído | O sucessor é OHF-Voice/piper1-gpl (GPL-3.0). O Gestor usa as vozes Piper pelo sherpa-onnx (Apache-2.0), sem incorporar código GPL. |
| open-jarvis/OpenJarvis | Apache-2.0 | não instalado; conceitos aproveitados | É feito para modelos locais via Ollama. Num i5-6400 sem GPU, um modelo local útil responderia em dezenas de segundos. Os requisitos de assistente pessoal (voz contínua, memória, interrupção, proatividade) já estão implementados no Gestor. |
| wonderwhy-er/DesktopCommanderMCP (o "RDC" do ChatGPT) | MIT | configurado mas **desligado** no Gestor | Teria cerca de 40 ferramentas no prompt, gastando tokens, e é redundante com as ferramentas nativas testadas (PowerShell, arquivos, processos, tela, mouse, teclado). O acesso RDC do ChatGPT é separado: o Gestor **não** o herda. |

## Geração de imagens gratuita (LINE Stickers)
- Hoje as imagens são geradas no ChatGPT pela web (sua conta Plus), num fluxo conduzido por outra sessão do Claude Code (Desktop/LINE-Stickers).
- Sem GPU, modelos locais de imagem (SDXL/Flux) levariam minutos por imagem na CPU. Também não garantem texto japonês correto nem fundo realmente transparente. **Não substitui com qualidade.**
- Conclusão: o gargalo é a cota do ChatGPT e o fato de o fluxo depender da interface web logada. As etapas sem IA (recorte, transparência, redimensionamento, controle de qualidade, ZIP, metadados) já são scripts em LINE-Stickers/tools.
