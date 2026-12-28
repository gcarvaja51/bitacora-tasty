# Reanuda (quita el STOP de) todas las cuentas visibles de la Prueba de fondeo. Lo lanza una Tarea Programada de una sola vez.
$log = Join-Path $PSScriptRoot 'reanudar_fondeo.log'
try {
  $r = Invoke-RestMethod -Method Post -Uri 'https://web-production-23473.up.railway.app/api/fondeo-demo/stop' -ContentType 'application/json' -Body '{"cuenta":"todas","accion":"reanudar"}' -TimeoutSec 60
  "$(Get-Date -Format s) ok=$($r.ok) hechas=$($r.hechas -join ',') stops=$(@($r.stops).Count)" | Add-Content $log
} catch { "$(Get-Date -Format s) ERROR $($_.Exception.Message)" | Add-Content $log }
