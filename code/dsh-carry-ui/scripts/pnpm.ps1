param(
  [Parameter(ValueFromRemainingArguments = $true)]
  [string[]]$PnpmArgs
)

$ErrorActionPreference = "Stop"
$nodeDir = Join-Path $env:USERPROFILE ".dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin"
$env:PATH = "$PSScriptRoot\bin;$nodeDir;$env:PATH"

& (Join-Path $PSScriptRoot "bin\pnpm.cmd") @PnpmArgs
exit $LASTEXITCODE
