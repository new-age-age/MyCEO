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

export function runPS(command, { timeoutMs = 60000, cwd, maxOut = 20000, onSpawn } = {}) {
  return new Promise(resolve => {
    const t0 = Date.now();
    // -EncodedCommand evita qualquer problema de aspas
    const enc = Buffer.from("[Console]::OutputEncoding=[Text.Encoding]::UTF8; $ProgressPreference='SilentlyContinue'; " + command, "utf16le").toString("base64");
    const p = spawn(PS, ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", enc], { cwd: cwd || os.homedir(), env: cleanEnv(), windowsHide: true });
    if (onSpawn) try { onSpawn(p); } catch {} // expõe o processo real (cancelamento via taskkill)
    let out = "", err = "";
    const cap = (s, add) => (s.length < maxOut ? s + add : s);
    p.stdout.on("data", d => (out = cap(out, d.toString("utf8"))));
    p.stderr.on("data", d => (err = cap(err, d.toString("utf8"))));
    const timer = setTimeout(() => { try { spawn("taskkill", ["/pid", String(p.pid), "/t", "/f"], { windowsHide: true }); } catch {} }, timeoutMs);
    p.on("close", code => {
      clearTimeout(timer);
      resolve({ ok: code === 0, codigo: code, saida: out.slice(0, maxOut).trim(), erro: err.replace(/#< CLIXML[\s\S]*?<\/Objs>/g, "").slice(0, 4000).trim(), ms: Date.now() - t0, tempoEsgotado: Date.now() - t0 >= timeoutMs });
    });
    p.on("error", e => { clearTimeout(timer); resolve({ ok: false, codigo: -1, saida: "", erro: e.message, ms: 0 }); });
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
  const r = await runPS(`Start-Process -FilePath '${a}' ${args ? `-ArgumentList '${String(args).replace(/'/g, "''")}'` : ""} -PassThru | Select-Object Id,ProcessName | ConvertTo-Json -Compress`, { timeoutMs: 20000 });
  if (!r.ok) throw new Error(r.erro || "não abriu");
  return r.saida;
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
  const r = await runPS(`${USER32} Add-Type -AssemblyName System.Windows.Forms,System.Drawing;
$b=[System.Windows.Forms.SystemInformation]::VirtualScreen; $bmp=New-Object System.Drawing.Bitmap $b.Width,$b.Height;
$g=[System.Drawing.Graphics]::FromImage($bmp); $g.CopyFromScreen($b.Left,$b.Top,0,0,$bmp.Size);
$w=[Math]::Min(${largura},$b.Width); $h=[int]($b.Height*$w/$b.Width); $s=New-Object System.Drawing.Bitmap $bmp,$w,$h;
$enc=[System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders()|?{$_.MimeType -eq 'image/jpeg'}; $p=New-Object System.Drawing.Imaging.EncoderParameters 1;
$p.Param[0]=New-Object System.Drawing.Imaging.EncoderParameter ([System.Drawing.Imaging.Encoder]::Quality),[long]70; $s.Save('${lit}',$enc,$p);
$t=New-Object System.Text.StringBuilder 256; [U32]::GetWindowText([U32]::GetForegroundWindow(),$t,256)|Out-Null;
"{0}x{1}|{2}x{3}|{4}" -f $b.Width,$b.Height,$w,$h,$t.ToString()`, { timeoutMs: 30000 });
  if (!r.ok || !fs.existsSync(file)) throw new Error(r.erro || "falha ao capturar a tela");
  const [real, red, janela] = r.saida.split("|");
  // limpa capturas antigas (mantém 30)
  const all = fs.readdirSync(SHOTS).sort();
  for (const f of all.slice(0, Math.max(0, all.length - 30))) try { fs.unlinkSync(path.join(SHOTS, f)); } catch {}
  return { arquivo: file, telaReal: real, imagem: red, janelaAtiva: janela, base64: fs.readFileSync(file).toString("base64") };
}

// x,y na escala da captura (imagem reduzida) → convertidos para a tela real
export async function mouseClick(x, y, { botao = "esquerdo", duplo = false, escala = 1 } = {}) {
  const X = Math.round(x * escala), Y = Math.round(y * escala);
  const down = botao === "direito" ? "0x0008" : "0x0002", up = botao === "direito" ? "0x0010" : "0x0004";
  const click = `[U32]::mouse_event(${down},0,0,0,[UIntPtr]::Zero); Start-Sleep -Milliseconds 40; [U32]::mouse_event(${up},0,0,0,[UIntPtr]::Zero);`;
  const r = await runPS(`${USER32} [U32]::SetCursorPos(${X},${Y}) | Out-Null; Start-Sleep -Milliseconds 80; ${click} ${duplo ? "Start-Sleep -Milliseconds 90; " + click : ""} 'ok'`);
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
