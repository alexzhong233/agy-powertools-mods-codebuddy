#Requires -Version 5.1
param(
  [string]$HomePath,
  [switch]$PurgeData,
  [switch]$Json
)

Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Stop'

function Get-NodeVersion {
  param([string]$ExePath)
  $raw = & $ExePath '--version' 2>$null
  $text = ($raw | Out-String).Trim()
  if ($text.StartsWith('v')) { $text = $text.Substring(1) }
  if ($text -match '^(\d+)\.(\d+)') {
    return @{ Major = [int]$Matches[1]; Minor = [int]$Matches[2] }
  }
  return $null
}

function Test-UsableNode {
  param([string]$ExePath)
  if (-not $ExePath) { return $false }
  if ($ExePath -match '[^\x00-\x7F]') { return $false }
  if (-not (Test-Path -LiteralPath $ExePath -PathType Leaf)) { return $false }
  $version = Get-NodeVersion -ExePath $ExePath
  if ($null -eq $version) { return $false }
  if ($version.Major -gt 22) { return $true }
  if ($version.Major -eq 22 -and $version.Minor -ge 13) { return $true }
  return $false
}

$nodeExe = $null
$pathNode = Get-Command -Name 'node' -CommandType Application -ErrorAction SilentlyContinue
if ($null -ne $pathNode) {
  foreach ($candidate in $pathNode) {
    if (Test-UsableNode -ExePath $candidate.Source) { $nodeExe = $candidate.Source; break }
  }
}
if (-not $nodeExe -and $env:APPDATA) {
  $agyNode = Join-Path (Join-Path (Join-Path $env:APPDATA 'Antigravity') 'bin') 'agy-node.cmd'
  if (Test-UsableNode -ExePath $agyNode) { $nodeExe = $agyNode }
}
if (-not $nodeExe) {
  Write-Error 'Node.js >= 22.13 is required. Install Node.js or make %APPDATA%\Antigravity\bin\agy-node.cmd provide it.'
  exit 1
}

$installer = Join-Path (Join-Path $PSScriptRoot 'scripts') 'uninstall.mjs'
if (-not (Test-Path -LiteralPath $installer -PathType Leaf)) { Write-Error "Missing uninstaller: $installer"; exit 1 }

$nodeArgs = @($installer)
if ($HomePath) { $nodeArgs += @('--home', $HomePath) }
if ($PurgeData) { $nodeArgs += '--purge-data' }
if ($Json) { $nodeArgs += '--json' }

& $nodeExe @nodeArgs
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
