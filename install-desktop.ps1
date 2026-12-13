[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
$source = Join-Path $PSScriptRoot 'plugins\agentdesk'
$desktopProgram = Join-Path $PSScriptRoot 'desktop\AgentDesk.exe'
if (!(Test-Path -LiteralPath $desktopProgram -PathType Leaf)) { throw 'Build the desktop first with .\build.ps1 -DesktopOnly.' }
$apps = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'AgentDesk\desktop'
$location = Join-Path $apps '4.4.0'
New-Item -Path $location -ItemType Directory -Force | Out-Null
foreach ($file in @('AgentDesk.exe','chat.patch.yml')) {
    $from = if ($file -eq 'AgentDesk.exe') { $desktopProgram } else { Join-Path $source $file }
    $to = Join-Path $location $file
    if (!(Test-Path -LiteralPath $to) -or (Get-FileHash -LiteralPath $from).Hash -ne (Get-FileHash -LiteralPath $to).Hash) {
        Copy-Item -LiteralPath $from -Destination $to -Force
    }
    if ((Get-FileHash -LiteralPath $from).Hash -ne (Get-FileHash -LiteralPath $to).Hash) { throw "App file mismatch: $file" }
}
$target = Join-Path $location 'AgentDesk.exe'
$desktop = [Environment]::GetFolderPath('DesktopDirectory')
$linkPath = Join-Path $desktop 'AgentDesk 多方协作台.lnk'
$shell = New-Object -ComObject WScript.Shell
$link = $shell.CreateShortcut($linkPath)
$homeRoot = if ($env:CODEX_HOME) { $env:CODEX_HOME } else { Join-Path $env:USERPROFILE '.codex' }
$previous = Join-Path $homeRoot 'plugins\cache\agentdesk-local\agentdesk\1.0.0\AgentDesk.exe'
$ours = $link.TargetPath -match ('^'+[regex]::Escape($apps)+'\\\d+\.\d+\.\d+\\AgentDesk\.exe$')
if ((Test-Path -LiteralPath $linkPath) -and $link.TargetPath -ne $target -and $link.TargetPath -ne $previous -and !$ours) {
    throw 'A different desktop shortcut already exists. It was left untouched.'
}
$link.TargetPath = $target
$link.WorkingDirectory = $location
$link.Description = 'AgentDesk 多方协作台 4.4.0 · 多窗口工作台与 Grok 会话查找'
$link.IconLocation = "$target,0"
$link.Arguments = ''
$link.Save()
if ($shell.CreateShortcut($linkPath).TargetPath -ne $target) { throw 'Shortcut check failed.' }
Write-Host "Desktop: $linkPath"
