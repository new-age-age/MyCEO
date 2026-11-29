# Teste real de controle de interface gráfica (teclado + janela) — usado pelo catálogo de capacidades.
# Abre o Bloco de Notas num arquivo temporário, traz a janela para a frente, digita um texto único
# pela automação de teclado, salva com Ctrl+S, fecha e devolve o conteúdo salvo (prova independente).
param([string]$Marca = "gui-teste")
$ErrorActionPreference = "Stop"
$sig = '[DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h); [DllImport("user32.dll")] public static extern void keybd_event(byte b, byte s, uint f, UIntPtr e); [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow(); [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, IntPtr p); [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId(); [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint a, uint b, bool f); [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr h); [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c); [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r); [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y); [DllImport("user32.dll")] public static extern void mouse_event(uint f, uint x, uint y, uint d, UIntPtr e); public struct RECT { public int Left, Top, Right, Bottom; }'
Add-Type -MemberDefinition $sig -Name W -Namespace GuiTeste
Add-Type -AssemblyName System.Windows.Forms
$arq = Join-Path $env:TEMP ("jays-gui-" + [guid]::NewGuid().ToString("N").Substring(0, 8) + ".txt")
Set-Content -Path $arq -Value "" -NoNewline
$p = Start-Process -FilePath (Join-Path $env:windir "system32\notepad.exe") -ArgumentList "`"$arq`"" -PassThru
try {
  $h = [IntPtr]::Zero
  for ($i = 0; $i -lt 20 -and $h -eq [IntPtr]::Zero; $i++) { Start-Sleep -Milliseconds 300; $p.Refresh(); $h = $p.MainWindowHandle }
  if ($h -eq [IntPtr]::Zero) { throw "janela do Bloco de Notas não apareceu" }
  # tecla Alt "solta" libera o SetForegroundWindow para um processo em segundo plano
  [GuiTeste.W]::keybd_event(0x12, 0, 0, [UIntPtr]::Zero); [GuiTeste.W]::keybd_event(0x12, 0, 2, [UIntPtr]::Zero)
  # liga a fila de entrada à da janela da frente para o Windows permitir trocar o foco
  $tFrente = [GuiTeste.W]::GetWindowThreadProcessId([GuiTeste.W]::GetForegroundWindow(), [IntPtr]::Zero)
  $tEu = [GuiTeste.W]::GetCurrentThreadId()
  [void][GuiTeste.W]::AttachThreadInput($tEu, $tFrente, $true)
  [void][GuiTeste.W]::ShowWindow($h, 9); [void][GuiTeste.W]::BringWindowToTop($h); [void][GuiTeste.W]::SetForegroundWindow($h)
  [void][GuiTeste.W]::AttachThreadInput($tEu, $tFrente, $false)
  Start-Sleep -Milliseconds 500
  # como uma pessoa: clique real do mouse dentro da área de texto da janela (dá o foco a ela)
  $r = New-Object GuiTeste.W+RECT; [void][GuiTeste.W]::GetWindowRect($h, [ref]$r)
  $x = [int](($r.Left + $r.Right) / 2); $y = [int]($r.Top + ($r.Bottom - $r.Top) * 0.55)
  [void][GuiTeste.W]::SetCursorPos($x, $y); Start-Sleep -Milliseconds 120
  [GuiTeste.W]::mouse_event(0x0002, 0, 0, 0, [UIntPtr]::Zero); Start-Sleep -Milliseconds 50; [GuiTeste.W]::mouse_event(0x0004, 0, 0, 0, [UIntPtr]::Zero)
  Start-Sleep -Milliseconds 600
  $frente = [GuiTeste.W]::GetForegroundWindow() -eq $h
  # SEGURANÇA: nunca digita se a janela da frente não for a do teste (o texto cairia em outro programa)
  if (-not $frente) { throw "a janela do teste não ficou em primeiro plano; nada foi digitado" }
  [System.Windows.Forms.SendKeys]::SendWait($Marca)
  Start-Sleep -Milliseconds 500
  [System.Windows.Forms.SendKeys]::SendWait("^s")
  Start-Sleep -Milliseconds 1500
} finally {
  Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue
}
$conteudo = Get-Content $arq -Raw
Remove-Item $arq -Force -ErrorAction SilentlyContinue
"clique=($x,$y) janela_na_frente=$frente pid=$($p.Id) conteudo=[$conteudo]"
