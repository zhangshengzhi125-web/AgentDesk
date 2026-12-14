[CmdletBinding()]
param([switch]$NoShortcut, [switch]$CodexOnly, [switch]$NoGrok, [switch]$LongWait)
$ErrorActionPreference = 'Stop'
$catalog = 'agentdesk-local'
$plugin = "agentdesk@$catalog"
$source = Join-Path $PSScriptRoot 'plugins\agentdesk'
$rootPath = [IO.Path]::GetFullPath($PSScriptRoot)
$cli = (Get-Command 'codex.exe' -CommandType Application -ErrorAction Stop).Source
function Invoke-CodexBridgeCommand([string[]]$Arguments) {
    $result = & $cli @Arguments
    if ($LASTEXITCODE -ne 0) { throw "Codex failed: $Arguments" }
    return ($result -join [Environment]::NewLine) | ConvertFrom-Json
}
if (!(Test-Path -LiteralPath "$source\AgentDesk.exe")) { throw 'Run build.ps1 first.' }
$catalogs = Invoke-CodexBridgeCommand -Arguments @('plugin','marketplace','list','--json')
$registered = $catalogs.marketplaces | Where-Object { $_.name -eq $catalog }
if ($registered) {
    if ($registered.root.Replace('\\?\','').TrimEnd('\') -ne $rootPath.TrimEnd('\')) {
        throw "The marketplace name is already registered to $($registered.root). No changes made."
    }
} else {
    $null = Invoke-CodexBridgeCommand -Arguments @('plugin','marketplace','add',$rootPath,'--json')
}
$manifest = Get-Content -LiteralPath "$source\plugin.json" -Raw | ConvertFrom-Json
$homeRoot = if ($env:CODEX_HOME) { $env:CODEX_HOME } else { Join-Path $env:USERPROFILE '.codex' }
$cache = Join-Path $homeRoot "plugins\cache\$catalog\agentdesk"
$versionPath = Join-Path $cache $manifest.version
function Test-BridgeFiles([string]$Directory) {
    foreach ($file in Get-ChildItem -LiteralPath $source -File -Recurse) {
        $cached = Join-Path $Directory $file.FullName.Substring($source.Length+1)
        if (!(Test-Path -LiteralPath $cached) -or (Get-FileHash -LiteralPath $file.FullName).Hash -ne (Get-FileHash -LiteralPath $cached).Hash) { return $false }
    }
    return $true
}
$initial = Invoke-CodexBridgeCommand -Arguments @('plugin','list','--marketplace',$catalog,'--json')
if (($initial.installed | Where-Object { $_.pluginId -eq $plugin -and $_.enabled -and $_.version -eq $manifest.version }) -and (Test-BridgeFiles $versionPath)) {
    $install = [pscustomobject]@{installedPath=$versionPath}
} else {
    $install = Invoke-CodexBridgeCommand -Arguments @('plugin','add',$plugin,'--json')
}
$listing = Invoke-CodexBridgeCommand -Arguments @('plugin','list','--marketplace',$catalog,'--json')
if (!($listing.installed | Where-Object { $_.pluginId -eq $plugin -and $_.enabled -and $_.version -eq $manifest.version })) {
    throw 'The local plugin is not enabled in Codex.'
}
if (!(Test-BridgeFiles $install.installedPath)) { throw 'Codex cached files do not match this release.' }
Write-Host "Plugin enabled and checked: $plugin"
Write-Host "Plugin: $($install.installedPath)"
if ($LongWait) { & (Join-Path $PSScriptRoot 'tools\codex-wait.ps1') -Mode Enable }
else { & (Join-Path $PSScriptRoot 'tools\codex-wait.ps1') -Mode Refresh }
if (!$NoShortcut) { & (Join-Path $PSScriptRoot 'install-desktop.ps1') }
if (!$CodexOnly) {
    & (Join-Path $PSScriptRoot 'install-dsh.ps1')
    if (!$NoGrok -and (Get-Command 'grok-build.cmd' -ErrorAction SilentlyContinue)) {& (Join-Path $PSScriptRoot 'install-grok.ps1')}
}
