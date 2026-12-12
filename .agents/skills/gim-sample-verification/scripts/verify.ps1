# All options belong to the Python CLI. Select another interpreter with GIM_AUDIT_PYTHON.
$ErrorActionPreference = 'Stop'
$pythonExe = if ($env:GIM_AUDIT_PYTHON) { $env:GIM_AUDIT_PYTHON } else { 'python' }
& $pythonExe -B (Join-Path $PSScriptRoot 'verify.py') @args
exit $LASTEXITCODE
