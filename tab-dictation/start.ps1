param(
    [ValidateRange(1, 65535)][int]$Port = 17860,
    [string]$PublicUrl = '',
    [switch]$FastOnly,
    [switch]$Lazy,
    [switch]$Dev
)

$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot
$python = Join-Path $PSScriptRoot '.venv\Scripts\python.exe'
if (-not (Test-Path -LiteralPath $python)) {
    uv venv --python 3.13 .venv
    if ($LASTEXITCODE -ne 0) { throw 'Could not create the virtual environment.' }
}
uv pip install --python $python -r requirements.txt
if ($LASTEXITCODE -ne 0) { throw 'Could not install the local ASR dependencies.' }
$modelArgs = @()
if ($FastOnly) { $modelArgs += '--fast-only' }
& $python setup_models.py @modelArgs
if ($LASTEXITCODE -ne 0) { throw 'The local speech models are missing.' }
if ($Dev) {
    bun install --frozen-lockfile --ignore-scripts
    if ($LASTEXITCODE -ne 0) { throw 'Could not install the loader dependencies.' }
    bun run build
    if ($LASTEXITCODE -ne 0) { throw 'Could not build the development loader.' }
}
$serverArgs = @('--port', $Port) + $modelArgs
if ($PublicUrl) { $serverArgs += @('--public-url', $PublicUrl) }
if ($Lazy) { $serverArgs += '--lazy' }
$vite = $null
try {
    if ($Dev) {
        $serverArgs += '--dev'
        [void][System.IO.Directory]::CreateDirectory((Join-Path $PSScriptRoot '.run'))
        $vite = Start-Process -FilePath (Get-Command node).Source -WindowStyle Hidden -PassThru `
            -ArgumentList 'node_modules/vite/bin/vite.js' -WorkingDirectory $PSScriptRoot `
            -RedirectStandardOutput '.run\vite.log' -RedirectStandardError '.run\vite-error.log'
    }
    & $python server.py @serverArgs
    exit $LASTEXITCODE
} finally {
    if ($vite -and -not $vite.HasExited) { $vite.Kill() }
}
