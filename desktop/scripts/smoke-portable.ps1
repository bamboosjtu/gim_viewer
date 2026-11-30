param([Parameter(Mandatory)] [string] $PackageDirectory)
$ErrorActionPreference = 'Stop'
$repo = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
$package = (Resolve-Path -LiteralPath $PackageDirectory).Path
$manifest = Get-Content -LiteralPath (Join-Path $package 'portable-manifest.json') -Raw | ConvertFrom-Json
if ($manifest.executable -ne 'GIM-Reader.exe' -or $manifest.webview2.mode -ne 'fixedRuntime') { throw 'Unexpected portable package declaration' }
$work = Join-Path $repo ('tmp/portable-smoke/' + [guid]::NewGuid())
$null = New-Item -ItemType Directory -Path $work
foreach ($name in 'TEMP','TMP','TMPDIR','LOCALAPPDATA','APPDATA','WEBVIEW2_USER_DATA_FOLDER') {
    $path = Join-Path $work $name
    $null = New-Item -ItemType Directory -Path $path
    [Environment]::SetEnvironmentVariable($name,$path,'Process')
}
$validator = Join-Path $package 'validation-cli'
foreach ($asset in 'node.exe','command.js','gim-archive-reader.exe','ifc/web-ifc-api-node.cjs','ifc/web-ifc-node.wasm') {
    if (-not (Test-Path -LiteralPath (Join-Path $validator $asset) -PathType Leaf)) { throw "Missing validator asset: $asset" }
}
& (Join-Path $validator 'node.exe') (Join-Path $validator 'command.js') --version
if ($LASTEXITCODE -ne 0) { throw 'Packaged validator did not start' }
$exe = Join-Path $package $manifest.executable
$child = Start-Process -FilePath $exe -WorkingDirectory $package -WindowStyle Hidden -PassThru
try {
    $deadline = [datetime]::UtcNow.AddSeconds(60)
    do {
        if ($child.HasExited) { throw "Portable exited before startup ($($child.ExitCode))" }
        $child.Refresh()
        # API can hide the first window on unattended runners. Verify the packaged WebView is actually running.
        $webview = Get-CimInstance Win32_Process -Filter "ParentProcessId=$($child.Id)" |
            Where-Object { $_.ExecutablePath -and $_.ExecutablePath -ieq (Join-Path $package 'webview2-fixed-runtime/msedgewebview2.exe') }
        if ($webview -and $child.Responding) { Write-Output "Portable v$($manifest.version) launched its packaged WebView"; return }
        Start-Sleep -Milliseconds 250
    } while ([datetime]::UtcNow -lt $deadline)
    throw 'Portable did not launch the packaged WebView within 60 seconds'
} finally {
    if (!$child.HasExited) { $child.Kill($true); $child.WaitForExit() }
    $child.Dispose()
}
