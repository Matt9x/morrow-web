$ErrorActionPreference = 'Stop'
node (Join-Path $PSScriptRoot 'prepare-web-release.mjs') @args
exit $LASTEXITCODE
