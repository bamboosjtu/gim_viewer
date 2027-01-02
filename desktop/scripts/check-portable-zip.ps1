# Read the archive in place. Do not extract entries to the runner's file system.
param(
    [Parameter(Mandatory)][string]$ZipPath,
    [Parameter(Mandatory)][string]$ExpectedCommit
)
$ErrorActionPreference = 'Stop'
$zip = Get-Item -LiteralPath $ZipPath
$prefix = $zip.BaseName
$packageDir = Join-Path $zip.DirectoryName $prefix
$archive = [IO.Compression.ZipFile]::OpenRead($zip.FullName)
try {
    function Get-PortableEntry([string]$Name) {
        $item = $archive.GetEntry("$prefix/$Name")
        if ($null -eq $item -or $item.Length -eq 0) {
            throw "Portable ZIP entry missing or empty: $Name"
        }
        return $item
    }

    function Get-PortableDigest([string]$Name) {
        $stream = (Get-PortableEntry $Name).Open()
        try { return (Get-FileHash -InputStream $stream -Algorithm SHA256).Hash }
        finally { $stream.Dispose() }
    }

    foreach ($entry in @('GIM-Reader.exe', 'LICENSE', '使用说明.txt', 'validation-cli/NODE-LICENSE.txt',
        'webview2-fixed-runtime/msedgewebview2.exe', 'webview2-fixed-runtime/msedge.dll',
        'webview2-fixed-runtime/icudtl.dat', 'webview2-fixed-runtime/resources.pak')) {
        $null = Get-PortableEntry $entry
    }
    $reader = [IO.StreamReader]::new((Get-PortableEntry 'portable-manifest.json').Open())
    try { $manifest = $reader.ReadToEnd() | ConvertFrom-Json }
    finally { $reader.Dispose() }
    if ($manifest.commit -ne $ExpectedCommit -or $manifest.buildMode -ne 'benchmark' -or
        $manifest.portable -ne $true -or $manifest.webview2.mode -ne 'fixedRuntime') {
        throw 'Portable ZIP manifest does not match this benchmark build'
    }

    $inventoryName = 'validation-cli/runtime-v1.json'
    $staged = Join-Path $packageDir $inventoryName
    if ((Get-PortableDigest $inventoryName) -ne (Get-FileHash -LiteralPath $staged -Algorithm SHA256).Hash) {
        throw 'Portable ZIP validator inventory differs from the staged runtime'
    }
    $inventory = Get-Content -LiteralPath $staged -Raw | ConvertFrom-Json -AsHashtable
    if ($inventory -isnot [Collections.IDictionary] -or $inventory.Count -eq 0) {
        throw 'Empty or invalid validator inventory'
    }
    foreach ($asset in $inventory.GetEnumerator()) {
        if ($asset.Value -notmatch '^[a-fA-F0-9]{64}$' -or
            (Get-PortableDigest "validation-cli/$($asset.Key)") -ne $asset.Value) {
            throw "Portable ZIP validator digest mismatch: $($asset.Key)"
        }
    }
} finally { $archive.Dispose() }
