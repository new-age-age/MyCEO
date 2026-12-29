// ============================================================
// Gestor — controle do computador Windows
// Prioridade: comandos/arquivos estruturados (PowerShell, fs). Automação visual
// (tela, mouse, teclado) só quando não há alternativa. Sem dependências extras:
// usa PowerShell 5.1 + System.Drawing + user32 (já existem no Windows).
// ============================================================
import { spawn } from "child_process";
import fs from "fs";
import path from "path";
import os from "os";
import { DATA_DIR } from "./db.js";

const PS = "powershell.exe";
const SHOTS = path.join(DATA_DIR, "telas");
fs.mkdirSync(SHOTS, { recursive: true });

// Ambiente limpo: nunca vaza variáveis do proxy para os processos filhos
export function cleanEnv(extra = {}) {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (/^ANTHROPIC_|^CLAUDE_CONFIG_DIR$|^CLAUDE_CODE_OAUTH/.test(k)) delete env[k];
  return { ...env, ...extra };
}

export function runPS(command, { timeoutMs = 60000, cwd, maxOut = 20000, onSpawn, signal } = {}) {
  return new Promise(resolve => {
    if(signal?.aborted)return resolve({ok:false,codigo:-1,saida:"",erro:"Interrompida",ms:0});
    const t0 = Date.now();
    // -EncodedCommand evita qualquer problema de aspas
    const enc = Buffer.from("[Console]::OutputEncoding=[Text.Encoding]::UTF8; $ProgressPreference='SilentlyContinue'; " + command, "utf16le").toString("base64");
    const p = spawn(PS, ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", enc], { cwd: cwd || os.homedir(), env: cleanEnv(), windowsHide: true });
    if (onSpawn) try { onSpawn(p); } catch {} // expõe o processo real (cancelamento via taskkill)
    let out = "", err = "";
    const cap = (s, add) => (s.length < maxOut ? s + add : s);
    p.stdout.on("data", d => (out = cap(out, d.toString("utf8"))));
    p.stderr.on("data", d => (err = cap(err, d.toString("utf8"))));
    const interromper=()=>{
      if(p.pid && p.exitCode==null && p.signalCode==null) {
        try {spawn("taskkill",["/pid",String(p.pid),"/t","/f"],{windowsHide:true}).on("error",()=>p.kill())}catch{p.kill()}
      }
    };
    const timer=setTimeout(interromper,timeoutMs);
    signal?.addEventListener("abort",interromper,{once:true});
    const limpar=()=>{clearTimeout(timer);signal?.removeEventListener("abort",interromper)};
    p.on("close", code => {
      limpar();
      resolve({ ok: code === 0 && !signal?.aborted, codigo: signal?.aborted?-1:code, saida: out.slice(0, maxOut).trim(), erro: err.replace(/#< CLIXML[\s\S]*?<\/Objs>/g, "").slice(0, 4000).trim(), ms: Date.now() - t0, tempoEsgotado: Date.now() - t0 >= timeoutMs });
    });
    p.on("error", e => { limpar(); resolve({ ok: false, codigo: -1, saida: "", erro: e.message, ms: 0 }); });
  });
}

// ---------- Arquivos ----------
export function resolvePath(p) {
  let s = String(p || "").trim().replace(/^"|"$/g, "");
  if (s.startsWith("~")) s = path.join(os.homedir(), s.slice(1));
  s = s.replace(/%USERPROFILE%/gi, os.homedir()).replace(/%DESKTOP%/gi, path.join(os.homedir(), "Desktop"));
  return path.resolve(s);
}
export function readFile(p, max = 40000) {
  const f = resolvePath(p);
  const st = fs.statSync(f);
  if (st.isDirectory()) return { pasta: true, itens: listDir(f).itens };
  if (st.size > 15 * 1024 * 1024) throw new Error("arquivo grande demais para ler (" + Math.round(st.size / 1e6) + " MB)");
  const buf = fs.readFileSync(f);
  if (buf.subarray(0, 4000).includes(0)) return { binario: true, tamanho: st.size };
  const txt = buf.toString("utf8");
  return { caminho: f, tamanho: st.size, texto: txt.slice(0, max), cortado: txt.length > max };
}
export function writeFile(p, conteudo, { anexar = false } = {}) {
  const f = resolvePath(p);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  if (fs.existsSync(f) && !anexar) {
    // backup automático antes de sobrescrever
    const bdir = path.join(DATA_DIR, "backups-arquivos");
    fs.mkdirSync(bdir, { recursive: true });
    fs.copyFileSync(f, path.join(bdir, Date.now() + "_" + path.basename(f)));
  }
  anexar ? fs.appendFileSync(f, conteudo, "utf8") : fs.writeFileSync(f, conteudo, "utf8");
  return { caminho: f, bytes: Buffer.byteLength(conteudo) };
}
export function listDir(p, max = 200) {
  const d = resolvePath(p);
  const itens = fs.readdirSync(d, { withFileTypes: true }).slice(0, max).map(e => {
    let tam = 0, mod = 0;
    try { const st = fs.statSync(path.join(d, e.name)); tam = st.size; mod = st.mtimeMs; } catch {}
    return { nome: e.name, tipo: e.isDirectory() ? "pasta" : "arquivo", tamanho: tam, modificado: new Date(mod).toISOString().slice(0, 16) };
  });
  return { caminho: d, itens };
}
export function makeDir(p) { const d = resolvePath(p); fs.mkdirSync(d, { recursive: true }); return { caminho: d }; }
export function movePath(de, para) {
  const a = resolvePath(de), b = resolvePath(para);
  fs.mkdirSync(path.dirname(b), { recursive: true });
  fs.renameSync(a, b);
  return { de: a, para: b };
}
// Exclusão SEMPRE pela Lixeira (recuperável)
export async function recycle(p) {
  const f = resolvePath(p);
  if (!fs.existsSync(f)) throw new Error("não existe: " + f);
  const isDir = fs.statSync(f).isDirectory();
  const lit = f.replace(/'/g, "''");
  const r = await runPS(`Add-Type -AssemblyName Microsoft.VisualBasic; [Microsoft.VisualBasic.FileIO.FileSystem]::${isDir ? "DeleteDirectory" : "DeleteFile"}('${lit}','OnlyErrorDialogs','SendToRecycleBin'); 'ok'`);
  if (!r.ok) throw new Error(r.erro || "falhou");
  return { lixeira: f };
}

// ---------- Aplicativos e processos ----------
export async function openApp(alvo, args = "") {
  const a = String(alvo).replace(/'/g, "''");
  const r = await runPS(`Start-Process -ErrorAction Stop -FilePath '${a}' ${args ? `-ArgumentList '${String(args).replace(/'/g, "''")}'` : ""} -PassThru | Select-Object Id,ProcessName | ConvertTo-Json -Compress`, { timeoutMs: 20000 });
  if (!r.ok) throw new Error(r.erro || "não abriu");
  return r.saida;
}

// O Windows pode reutilizar uma janela que ja existe. Confira a janela, nao o PID do lancador.
export async function checkWindows({ processo, site, resumo = false }) {
  const filter = processo ? " -and $_.ProcessName -eq '" + String(processo).replace(/'/g, "''") + "'" : "";
  const query = "Get-Process -ErrorAction Stop | Where-Object { $_.Id -ne $PID" + filter;
  const command = resumo
    ? query + " } | Sort-Object WorkingSet64 -Descending | Select-Object -First 5 -ExpandProperty ProcessName"
    : query + " -and $_.MainWindowHandle -ne 0 } | Select-Object -ExpandProperty ProcessName -Unique";
  if (site) {
    if (!["chrome", "msedge"].includes(processo) || !/^[a-z0-9.-]+$/.test(site)) throw new Error("Destino invalido.");
    const inspect = [
      "Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes",
      "$edit = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty,[System.Windows.Automation.ControlType]::Edit)",
      "$end = [DateTime]::UtcNow.AddSeconds(7)",
      "do {",
      "  $apps = Get-Process -ErrorAction Stop | Where-Object { $_.ProcessName -eq '" + processo + "' -and $_.MainWindowHandle -ne 0 }",
      "  foreach ($app in $apps) {",
      "    try {",
      "      $root = [System.Windows.Automation.AutomationElement]::FromHandle($app.MainWindowHandle)",
      "      $fields = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants,$edit)",
      "      foreach ($field in $fields) {",
      "        if ($field.Current.IsOffscreen -or $field.Current.ClassName -ne 'OmniboxViewViews') { continue }",
      "        $v = $field.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).Current.Value",
      "        if ($v -notmatch '^https?://') { $v = 'https://' + $v }",
      "        if (([uri]$v).Host -eq '" + site + "') { 'match'; exit 0 }",
      "      }",
      "    } catch { continue }",
      "  }",
      "  Start-Sleep -Milliseconds 350",
      "} while ([DateTime]::UtcNow -lt $end)",
    ].join("\n");
    const result = await runPS(inspect, { timeoutMs: 12000 });
    return result.ok && result.saida === "match" ? [processo] : [];
  }
  const result = await runPS(command, { timeoutMs: 8000 });
  if (!result.ok) throw new Error("Falha ao consultar as janelas do Windows.");
  return [...new Set(result.saida.split(/\r?\n/).filter(Boolean))];
}

export async function openVoiceTarget(a) {
  if (a.app) {
    if (!["Claude", "ChatGPT"].includes(a.app)) throw new Error("Aplicativo desconhecido.");
    const result = await runPS("Get-StartApps -Name '" + a.app + "' | Where-Object Name -eq '" + a.app + "' | Select-Object -First 1 -ExpandProperty AppID");
    if (!result.ok || !/^[\w.-]+![\w.-]+$/.test(result.saida)) throw new Error("Atalho do Windows indisponivel.");
    await openApp("explorer.exe", "shell:AppsFolder\\" + result.saida);
  } else {
    await openApp(a.alvo, a.argumentos);
  }
  if (!a.processo) return { conteudo: "Solicitei ao Windows a abertura de " + a.nome + "." };
  const target = a.site ? a.site + " no " + a.nome : a.nome;
  for (let i = 0; i < (a.site ? 1 : 4); i++) {
    const windows = await checkWindows(a);
    if (windows.length) return { conteudo: target + " est\u00e1 aberto no PC.", ok: true };
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  return { conteudo: "Enviei o pedido ao Windows, mas ainda n\u00e3o confirmei a abertura de " + target + ".", ok: false };
}

export async function listProcesses(filtro = "") {
  const f = String(filtro).replace(/'/g, "''");
  const r = await runPS(`Get-Process ${f ? `-Name '*${f}*'` : ""} -ErrorAction SilentlyContinue | Sort-Object WorkingSet64 -Descending | Select-Object -First 40 Id,ProcessName,@{n='MB';e={[math]::Round($_.WorkingSet64/1MB)}},@{n='Janela';e={$_.MainWindowTitle}} | ConvertTo-Json -Compress`);
  return r.saida || "[]";
}
export async function killProcess(pidOuNome) {
  const v = String(pidOuNome).trim();
  if (Number(v) === process.pid) throw new Error("não posso encerrar o próprio servidor do Gestor");
  const r = await runPS(/^\d+$/.test(v) ? `Stop-Process -Id ${v} -Force; 'ok'` : `Stop-Process -Name '${v.replace(/'/g, "''")}' -Force; 'ok'`);
  if (!r.ok) throw new Error(r.erro || "falhou");
  return "encerrado";
}

// ---------- Tela, mouse e teclado ----------
const USER32 = `Add-Type @"
using System; using System.Runtime.InteropServices;
public class U32 {
 [DllImport("user32.dll")] public static extern bool SetCursorPos(int x,int y);
 [DllImport("user32.dll")] public static extern void mouse_event(uint f,uint x,uint y,int d,UIntPtr e);
 [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
 [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
 [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, System.Text.StringBuilder s, int n);
}
"@; [U32]::SetProcessDPIAware() | Out-Null;`;

export async function screenshot({ largura = 1280 } = {}) {
  const file = path.join(SHOTS, `tela_${Date.now()}.jpg`);
  const lit = file.replace(/'/g, "''");
  const r = await runPS(`${USER32} $ErrorActionPreference='Stop'; Add-Type -AssemblyName System.Windows.Forms,System.Drawing; try {
$b=[System.Windows.Forms.SystemInformation]::VirtualScreen; $bmp=New-Object System.Drawing.Bitmap $b.Width,$b.Height;
$g=[System.Drawing.Graphics]::FromImage($bmp); $g.CopyFromScreen($b.Left,$b.Top,0,0,$bmp.Size);
$w=[Math]::Min(${largura},$b.Width); $h=[int]($b.Height*$w/$b.Width); $s=New-Object System.Drawing.Bitmap $bmp,$w,$h;
$s.Save('${lit}',[System.Drawing.Imaging.ImageFormat]::Jpeg);
$t=New-Object System.Text.StringBuilder 256; [U32]::GetWindowText([U32]::GetForegroundWindow(),$t,256)|Out-Null;
"{0}x{1}|{2}x{3}|{4}|{5}|{6}" -f $b.Width,$b.Height,$w,$h,$b.Left,$b.Top,$t.ToString()
} catch { Write-Output ("ERROR: "+$_.Exception.Message); exit 1 } finally { if($s){$s.Dispose()};if($g){$g.Dispose()};if($bmp){$bmp.Dispose()} }`, { timeoutMs: 30000 });
  if (!r.ok || !fs.existsSync(file)) { if(fs.existsSync(file))fs.unlinkSync(file); throw new Error(r.erro || r.saida || "falha ao capturar a tela"); }
  const bytes = fs.readFileSync(file);
  if (bytes.length < 16 || bytes[0] !== 0xff || bytes[1] !== 0xd8) { fs.unlinkSync(file); throw new Error("Captura invalida: imagem JPEG vazia ou truncada"); }
  const [real, red, ox, oy, ...titulo] = r.saida.split("|");
  const janela=titulo.join("|").trim(), origemX=Number(ox), origemY=Number(oy);
  if(!Number.isInteger(origemX)||!Number.isInteger(origemY)) throw new Error("Origem da tela invalida");
  // limpa capturas antigas (mantém 30)
  const all = fs.readdirSync(SHOTS).sort();
  for (const f of all.slice(0, Math.max(0, all.length - 30))) try { fs.unlinkSync(path.join(SHOTS, f)); } catch {}
  return { arquivo: file, telaReal: real, imagem: red, janelaAtiva: janela, origemX, origemY, base64: bytes.toString("base64") };
}

// x,y na escala da captura (imagem reduzida) → convertidos para a tela real
export function coordenadasTela(x,y,{escala=1,escalaX=escala,escalaY=escala,origemX=0,origemY=0}={}) {
  if(![x,y,escalaX,escalaY,origemX,origemY].every(Number.isFinite)||escalaX<=0||escalaY<=0)throw new Error("Coordenadas invalidas");
  return { X:origemX+Math.floor(x*escalaX), Y:origemY+Math.floor(y*escalaY) };
}
export async function mouseClick(x,y,{botao="esquerdo",duplo=false,escala=1,escalaX=escala,escalaY=escala,origemX=0,origemY=0,janelaEsperada}={}) {
  const {X,Y}=coordenadasTela(x,y,{escalaX,escalaY,origemX,origemY});
  const down = botao === "direito" ? "0x0008" : "0x0002", up = botao === "direito" ? "0x0010" : "0x0004";
  const click = `[U32]::mouse_event(${down},0,0,0,[UIntPtr]::Zero); Start-Sleep -Milliseconds 40; [U32]::mouse_event(${up},0,0,0,[UIntPtr]::Zero);`;
  if (typeof janelaEsperada !== "string") throw new Error("Captura atual obrigatoria antes do clique.");
  const esperado = Buffer.from(janelaEsperada,"utf8").toString("base64");
  const guard = "$h=[U32]::GetForegroundWindow();$t=New-Object System.Text.StringBuilder 256;[U32]::GetWindowText($h,$t,256)|Out-Null;if($t.ToString() -cne [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('" + esperado + "')){throw 'Janela alterada'};";
  const r = await runPS(`${USER32} ${guard} if(-not [U32]::SetCursorPos(${X},${Y})){throw 'Falha ao posicionar cursor'}; Start-Sleep -Milliseconds 80; ${guard} ${click} ${duplo ? "Start-Sleep -Milliseconds 90; " + guard + click : ""} 'ok'`);
  if (!r.ok) throw new Error(r.erro);
  return `clicado em ${X},${Y}`;
}
// Janela que está em primeiro plano agora (quem vai receber teclado/clique) — evidência e trava de segurança
export async function janelaDaFrente() {
  const r = await runPS(`${USER32} $h=[U32]::GetForegroundWindow(); $t=New-Object System.Text.StringBuilder 256; [U32]::GetWindowText($h,$t,256)|Out-Null; $t.ToString()`, { timeoutMs: 15000 });
  return r.saida.trim();
}
export async function typeText(texto) {
  // via área de transferência: preserva acentos e caracteres especiais
  const b64 = Buffer.from(String(texto), "utf8").toString("base64");
  const r = await runPS(`Add-Type -AssemblyName System.Windows.Forms; $old=Get-Clipboard -Raw -ErrorAction SilentlyContinue;
Set-Clipboard -Value ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${b64}'))); Start-Sleep -Milliseconds 60;
[System.Windows.Forms.SendKeys]::SendWait('^v'); Start-Sleep -Milliseconds 150; if($old){Set-Clipboard -Value $old}; 'ok'`);
  if (!r.ok) throw new Error(r.erro);
  return "digitado";
}
// teclas no formato SendKeys: {ENTER}, ^c (Ctrl+C), %{F4} (Alt+F4), {TAB}
export async function sendKeys(teclas) {
  const k = String(teclas).replace(/'/g, "''");
  const r = await runPS(`Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.SendKeys]::SendWait('${k}'); 'ok'`);
  if (!r.ok) throw new Error(r.erro);
  return "enviado";
}

// ---------- Recursos ----------
export async function systemStats() {
  const tot = os.totalmem(), livre = os.freemem();
  const cpus = os.cpus();
  return { ramTotalMB: Math.round(tot / 1048576), ramLivreMB: Math.round(livre / 1048576), ramGestorMB: Math.round(process.memoryUsage().rss / 1048576), nucleos: cpus.length, cpu: cpus[0]?.model, uptimeMin: Math.round(process.uptime() / 60) };
}
