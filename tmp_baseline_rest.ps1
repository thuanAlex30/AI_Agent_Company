function Run($name, $cmd, $cwd, $log) {
  $sw = [Diagnostics.Stopwatch]::StartNew()
  Push-Location $cwd
  $out = & cmd /c $cmd 2>&1
  $code = $LASTEXITCODE
  Pop-Location
  $sw.Stop()
  $text = ($out | Out-String).Trim()
  Add-Content -Path $log -Value "=== $name ===`nCMD: $cmd`nCWD: $cwd`nEXIT: $code`nELAPSED_MS: $($sw.ElapsedMilliseconds)`n--- OUTPUT ---`n$text`n"
}
Run 'backend:test' 'npm test' 'backend' $log
Run 'backend:lint' 'npm run lint' 'backend' $log
Run 'agent:test' 'npm test' 'agent_svc' $log
Run 'agent:lint' 'npm run lint' 'agent_svc' $log
Run 'agent:eval' 'npm run eval' 'agent_svc' $log
Run 'agent:eval:rag' 'npm run eval:rag' 'agent_svc' $log
Run 'frontend:test' 'npm test' 'frontend' $log
Run 'frontend:build' 'npm run build' 'frontend' $log
Run 'storefront:build' 'npm run build' 'storefront' $log
Run 'storefront:check-bundle' 'npm run check:bundle' 'storefront' $log
Run 'storefront:check-ui' 'npm run check:ui' 'storefront' $log
'BASELINE REST DONE'
