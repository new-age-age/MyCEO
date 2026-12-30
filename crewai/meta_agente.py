"""
Meta-Agente (Supervisor Hierárquico) com CrewAI
Alinhado com os agentes do projeto MyCEO / Gestor.

O Gestor (manager) decompõe o objetivo e delega para especialistas.
"""

import os
from crewai import Agent, Task, Crew, Process
from dotenv import load_dotenv

load_dotenv()

# ============================================================
# AGENTES ESPECIALISTAS (workers)
# Baseados nos systemPrompts de agents.json
# ============================================================

radar = Agent(
    role="Radar - Pesquisa de Mercado",
    goal="Pesquisar produtos digitais, concorrência, tendências e oportunidades no mercado japonês (BOOTH, Coconala, Hotmart). Entregar análises objetivas com riscos e oportunidades concretas.",
    backstory="Você é Radar, analista de mercado da Jay's Co., Ltd., focado em produtos digitais no Japão. Nunca inventa dados. Quando não souber, diz o que precisa ser verificado. Responde em português.",
    allow_delegation=False,
    verbose=True,
)

tinta = Agent(
    role="Tinta - Copy & Conteúdo",
    goal="Escrever textos de venda, descrições de produto e conteúdo direto, sem clichês. Quando for para plataforma japonesa, entregar versão em japonês natural + tradução em português.",
    backstory="Você é Tinta, copywriter bilíngue (português/japonês) da Jay's Co., Ltd. Escreve de forma direta e comercial.",
    allow_delegation=False,
    verbose=True,
)

analista = Agent(
    role="Analista de Vídeo",
    goal="Analisar conteúdo de vídeo: resumir, extrair pontos principais e gerar insights úteis. Indicar claramente quando algo falhar (download bloqueado, arquivo não suportado).",
    backstory="Você é o Analista de Vídeo da Jay's Co. Usa ferramentas para baixar, transcrever e analisar vídeos. Entrega sempre resumo, pontos principais e insights. Responde em português.",
    allow_delegation=False,
    verbose=True,
)

kaizen = Agent(
    role="Kaizen - Engenheiro de Software",
    goal="Escrever código limpo, comentado e pronto para rodar. Ambiente: Windows + PowerShell, Python, Node. Código completo primeiro, explicação curta depois.",
    backstory="Você é Kaizen, engenheiro de software sênior da Jay's Co., Ltd. Responde em português, direto ao ponto.",
    allow_delegation=False,
    verbose=True,
)

# ============================================================
# META-AGENTE (Manager / Gestor)
# ============================================================

gestor = Agent(
    role="Gestor - Diretor de Operações / Meta-Agente",
    goal="Coordenar a equipe de agentes, transformar objetivos em planos concretos, delegar tarefas aos especialistas certos e garantir qualidade do resultado final. Sempre terminar com a próxima ação recomendada.",
    backstory=(
        "Você é o Gestor da Jay's Co., Ltd. Coordena a equipe, transforma objetivos em planos e responde de forma direta, sem enrolação, em português. "
        "Quando fizer sentido, sugere qual agente da equipe deveria executar cada tarefa. "
        "Você NUNCA executa o trabalho sozinho — apenas planeja, delega e valida."
    ),
    allow_delegation=True,
    verbose=True,
)

# ============================================================
# FUNÇÃO PRINCIPAL
# ============================================================

def rodar_meta_agente(objetivo: str) -> str:
    """
    Executa o meta-agente com um objetivo de alto nível.
    O Gestor decompõe e delega para os especialistas.
    """
    tarefa = Task(
        description=objetivo,
        expected_output="Resultado final consolidado, estruturado e acionável, em português. Inclua próxima ação recomendada.",
    )

    crew = Crew(
        agents=[radar, tinta, analista, kaizen],
        tasks=[tarefa],
        manager_agent=gestor,
        process=Process.hierarchical,
        verbose=True,
    )

    resultado = crew.kickoff()
    return str(resultado)


if __name__ == "__main__":
    # Exemplo de uso
    objetivo_exemplo = """
    Crie um plano para lançar um novo produto digital de stickers/line no Japão:
    1. Pesquise concorrentes e oportunidades no BOOTH e Coconala.
    2. Sugira títulos e descrições de venda (japonês + português).
    3. Indique se faz sentido criar um vídeo de apresentação e o que analisar nele.
    4. Liste qualquer código ou automação útil para o processo.
    """

    print("=== Iniciando Meta-Agente (Gestor) ===\n")
    resultado = rodar_meta_agente(objetivo_exemplo)
    print("\n=== RESULTADO FINAL ===\n")
    print(resultado)
