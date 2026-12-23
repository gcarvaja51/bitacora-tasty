# ============================================================
#  Noticias de 3 estrellas temprano (23-dic-2026)
#  Guillermo: "hagamoslo desde las 7:45 am". El calendario de noticias llegaba
#  con el premercado (9:05), tarde para las de las 8:30. Esta tarea, lun-vie
#  7:45 (Tarea Bitacora_NoticiasTemprano, reintentos 8:05 y 8:20), le pide a
#  Claude que lea el calendario de Investing en el Chrome de Guillermo
#  (Investing bloquea las consultas automaticas) y devuelva el JSON por
#  pantalla; este script lo manda a POST /api/noticias. Claude solo tiene
#  permiso para las herramientas de Chrome (--allowedTools), nada mas.
#  El premercado de las 9:05 despues SUMA a esto (opts.unir), no lo borra.
# ============================================================
param([switch]$Forzar)

$BASE   = "https://web-production-23473.up.railway.app"
$REPO   = "C:\Users\gcarv\bitacora-tasty"
$datos  = Join-Path $REPO "datos"
$log    = Join-Path $datos "noticias_temprano_log.txt"
$prompt = Join-Path $REPO "scripts\noticias_temprano_prompt.md"
New-Item -ItemType Directory -Force -Path $datos | Out-Null
function Log($m) { "$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')  $m" | Out-File -FilePath $log -Append -Encoding utf8 }
function Avisar($titulo, $texto) {
    $body = @{ topic = 'bitacora_gcarvaja51'; title = $titulo; message = $texto; priority = 4; tags = @('warning') } | ConvertTo-Json
    try { Invoke-RestMethod -Uri "https://ntfy.sh/" -Method Post -ContentType "application/json; charset=utf-8" -Body ([System.Text.Encoding]::UTF8.GetBytes($body)) -TimeoutSec 20 | Out-Null } catch {}
}

. (Join-Path $REPO "scripts\calendario_nyse.ps1")
$motivo = Get-MotivoCierreNYSE
if ($motivo -and -not $Forzar) { Log "sin mercado hoy ($motivo)"; exit 0 }

$hoy = Get-Date -Format "yyyy-MM-dd"   # la PC esta en UTC-5 = dia de NY
try {
    $est = Invoke-RestMethod -Uri "$BASE/api/noticias?fecha=$hoy" -TimeoutSec 30
    if ($est.cargado -and -not $Forzar) { Log "ya cargado ($($est.fuente)): nada que hacer"; exit 0 }
} catch { Log "no se pudo consultar /api/noticias: $($_.Exception.Message)" }

$texto = [System.IO.File]::ReadAllText($prompt, [System.Text.Encoding]::UTF8)
Set-Location $REPO
Log "lanzando Claude para leer Investing"
$out = Join-Path $datos "noticias_temprano_salida.txt"
$err = Join-Path $datos "noticias_temprano_stderr.txt"
$p = Start-Process -FilePath "claude.cmd" -ArgumentList '-p', ('"' + ($texto -replace '"', '\"') + '"'), '--chrome', '--model', 'sonnet', '--allowedTools', '"ToolSearch mcp__claude-in-chrome__*"' `
    -RedirectStandardOutput $out -RedirectStandardError $err -NoNewWindow -PassThru
$null = $p.Handle
if (-not $p.WaitForExit(600000)) { try { $p.Kill() } catch {}; Log "TIMEOUT (10 min)" }

$salida = Get-Content $out -Raw -Encoding UTF8 -ErrorAction SilentlyContinue
$m = [regex]::Match([string]$salida, 'NOTICIAS\s+(\{.*\})')
if (-not $m.Success) {
    Log "Claude no devolvio el calendario. Salida: $(([string]$salida) -replace '\s+',' ')"
    $h = (Get-Date).Hour * 60 + (Get-Date).Minute
    if ($h -ge (8 * 60 + 15)) { Avisar "⚠️ Noticias de hoy sin cargar" "La lectura temprana del calendario de Investing fallo. Las noticias de las 8:30 no van a congelar entradas; el premercado de las 9:05 trae el resto." }
    exit 1
}
try {
    $cuerpo = $m.Groups[1].Value
    $obj = $cuerpo | ConvertFrom-Json
    if ($obj.fecha -ne $hoy) { Log "el JSON trae la fecha $($obj.fecha), no ${hoy}: no se manda"; exit 1 }
    $obj | Add-Member -NotePropertyName unir -NotePropertyValue $true -Force   # no borra lo que ya estuviera cargado hoy
    $cuerpo = $obj | ConvertTo-Json -Depth 6
    $r = Invoke-RestMethod -Uri "$BASE/api/noticias" -Method Post -ContentType "application/json; charset=utf-8" -Body ([System.Text.Encoding]::UTF8.GetBytes($cuerpo)) -TimeoutSec 30
    Log "enviado $hoy -> $((@($r.eventos) | ForEach-Object { $_.hora + ' ' + $_.evento }) -join ' | ')"
    exit 0
} catch { Log "ERROR enviando: $($_.Exception.Message)"; exit 1 }
