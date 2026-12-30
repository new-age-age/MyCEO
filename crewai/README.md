# Meta-Agente CrewAI para o Gestor (MyCEO)

Exemplo de meta-agente (supervisor hierárquico) usando CrewAI, alinhado com os agentes do sistema Gestor.

O **Gestor** atua como manager e delega para especialistas (Radar, Tinta, Analista, Kaizen etc.).

## Instalação

```bash
cd crewai
pip install -r requirements.txt
```

Configure uma chave de API (OpenAI, Anthropic, Gemini, ou use Ollama local):

```bash
export OPENAI_API_KEY=sk-...
# ou
export ANTHROPIC_API_KEY=...
```

## Uso

```bash
python meta_agente.py
```

Ou importe e chame programaticamente.

## Integração com o Gestor

Este é um protótipo independente. A lógica de orquestração pode ser adaptada para o `gestor/brain.js` existente, usando os `systemPrompt` de `agents.json`.
