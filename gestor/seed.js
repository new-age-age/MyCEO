// Semente da memória: projetos encontrados neste PC em 28/11/2026.
// Status real fica "SEM DADO" até o Gestor verificar (regra: nunca inventar dados).
const H = "C:\\Users\\JU";
export const SEED = {
  projetos: [
    { nome: "Jay's Co. — app do Gestor", caminho: H + "\\Downloads\\jays-co-v4\\claude-office", descricao: "Central de gestão com o Gestor (voz em tempo real, memória, tarefas, automações). Servidor Node na porta 3777.", status: "em operação", prioridade: 3, objetivo: "CEO conversa pelo celular com o Gestor, que executa tarefas no PC" },
    { nome: "LINE Stickers (Fumimaru Studio)", caminho: H + "\\Desktop\\LINE-Stickers", descricao: "Conjuntos originais de figurinhas LINE para o Japão. Controle em status.md.", status: "vários conjuntos enviados para revisão na LINE Creators (até 27/11/2026); ver status.md", prioridade: 3, proximo_passo: "acompanhar revisões; CEO cadastrar dados de recebimento na LINE Creators" },
    { nome: "Content clipping (campanhas)", descricao: "Operação de clipes pagos por views verificadas (Whop, Vyro, Clipping.net, ClipAffiliates, Reach.cat, Ssemble). Regras no CLAUDE.md.", prioridade: 2 },
    { nome: "Jayfine — loja Shopify", caminho: H + "\\Downloads\\jayfine-shopify-api", descricao: "Integração/API da loja Jayfine na Shopify.", prioridade: 2 },
    { nome: "Anime Filho Pródigo", caminho: H + "\\Desktop\\Anime_Filho_Prodigo", descricao: "Projeto de animação/roteiro do Filho Pródigo.", prioridade: 1 },
    { nome: "Yahoo Shopping Analysis", caminho: H + "\\Desktop\\Yahoo_Shopping_Analysis", descricao: "Análise de mercado no Yahoo Shopping (Japão).", prioridade: 1 },
    { nome: "Coconala — automação de pesquisa", caminho: H + "\\Desktop", descricao: "Scripts claude-coconala*.py para pesquisa de produtos/serviços de IA na Coconala.", prioridade: 1 },
    { nome: "ClaudeAfiliados", caminho: H + "\\ClaudeAfiliados", descricao: "Projeto de afiliados.", prioridade: 1 },
  ],
  memorias: [
    { texto: "A CEO (Juliana) mora no Japão; responder sempre em português do Brasil.", categoria: "preferencia", importancia: 3, fixa: 1 },
    { texto: "Regra da empresa: usar somente ferramentas gratuitas/open source; nada de APIs pagas, novas assinaturas ou despesas sem autorização explícita da CEO. Assinaturas existentes: Claude Pro (Claude Code) e ChatGPT Plus (Codex), respeitando os limites.", categoria: "instrucao", importancia: 3, fixa: 1 },
    { texto: "Nunca inventar dados: sem o número, dizer SEM DADO e como obter. Marcar afirmações como verificadas ou assunções quando for relatório.", categoria: "instrucao", importancia: 3, fixa: 1 },
    { texto: "O PC da empresa é Windows 10, Intel i5-6400 (4 núcleos), sem GPU dedicada, ligado quase 24h e roda outras ferramentas de IA: evitar processos pesados simultâneos.", categoria: "fato", importancia: 2 },
    { texto: "Delegação: Claude Code é o executor principal de programação; Codex é alternativa/segunda opinião (mais lento, ~2-3 min por tarefa simples). OmniRoute local (porta 20128) fornece modelos gratuitos (Gemini).", categoria: "fato", importancia: 2 },
  ],
};
