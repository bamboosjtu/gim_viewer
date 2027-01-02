# No application binaries or engineering data are needed for this contract.
$ErrorActionPreference = 'Stop'
$tmp = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../../tmp'))
$root = [IO.Directory]::CreateDirectory((Join-Path $tmp ([guid]::NewGuid().ToString('N'))))
try {
    $stage = Join-Path $root.FullName 'reader/validation-cli'
    $null = [IO.Directory]::CreateDirectory($stage)
    $inventory = 'validation-cli/runtime-v1.json'
    $digest = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData([Text.Encoding]::UTF8.GetBytes('payload')))
    $json = @{ 'command.js' = $digest; 'additional.cjs' = $digest } | ConvertTo-Json
    [IO.File]::WriteAllText((Join-Path $stage 'runtime-v1.json'), $json)
    $manifest = @{ commit = 'abc'; buildMode = 'benchmark'; portable = $true; webview2 = @{ mode = 'fixedRuntime' } }
    $files = @{
        'portable-manifest.json' = ($manifest | ConvertTo-Json)
        'GIM-Reader.exe' = 'exe'
        'LICENSE' = 'license'
        '使用说明.txt' = 'instructions'
        'validation-cli/NODE-LICENSE.txt' = 'license'
        'validation-cli/command.js' = 'payload'
        'validation-cli/additional.cjs' = 'payload'
        $inventory = $json
    }
    foreach ($file in 'msedgewebview2.exe', 'msedge.dll', 'icudtl.dat', 'resources.pak') {
        $files["webview2-fixed-runtime/$file"] = 'runtime'
    }

    function Test-PortableFixture([string]$ExpectedError) {
        $path = Join-Path $root.FullName 'reader.zip'
        $stream = [IO.File]::Create($path)
        $zip = [IO.Compression.ZipArchive]::new($stream, [IO.Compression.ZipArchiveMode]::Create)
        try {
            foreach ($entry in $files.GetEnumerator()) {
                $writer = [IO.StreamWriter]::new($zip.CreateEntry("reader/$($entry.Key)").Open())
                try { $writer.Write($entry.Value) } finally { $writer.Dispose() }
            }
        } finally { $zip.Dispose() }
        try { & "$PSScriptRoot/check-portable-zip.ps1" -ZipPath $path -ExpectedCommit 'abc' }
        catch {
            if ($ExpectedError -and $_.Exception.Message.Contains($ExpectedError)) { return }
            throw
        }
        if ($ExpectedError) { throw "Accepted invalid archive, expected $ExpectedError" }
    }

    Test-PortableFixture
    $files[$inventory] = '{}'
    Test-PortableFixture 'inventory differs'
    $files[$inventory] = $json
    $files['validation-cli/additional.cjs'] = 'changed'
    Test-PortableFixture 'digest mismatch: additional.cjs'
    $files['validation-cli/additional.cjs'] = ''
    Test-PortableFixture 'missing or empty: validation-cli/additional.cjs'
    $files.Remove('validation-cli/additional.cjs')
    Test-PortableFixture 'missing or empty: validation-cli/additional.cjs'
    Write-Host 'Portable archive checks passed'
} finally {
    $root.Delete($true)
}
