[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
$utf8=New-Object System.Text.UTF8Encoding($false)
$package=Join-Path $PSScriptRoot 'plugins\agentdesk'
$version=(Get-Content -LiteralPath "$package\plugin.json" -Raw | ConvertFrom-Json).version
$base=Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'AgentDesk'
$location=Join-Path $base "desktop\$version"
$program=Join-Path $location 'AgentDesk.exe'
$source=Join-Path $package 'AgentDesk.exe'
if (!(Test-Path -LiteralPath $program)) {
    New-Item -Path $location -ItemType Directory -Force | Out-Null
    Copy-Item -LiteralPath $source -Destination $program
}
if ((Get-FileHash -LiteralPath $source).Hash -ne (Get-FileHash -LiteralPath $program).Hash) {throw 'Grok MCP executable does not match this version.'}
$dir=Join-Path $env:USERPROFILE '.cursor'
$path=Join-Path $dir 'mcp.json'
$serverName='agentdesk'
$entry=[pscustomobject]@{command=$program;args=@('--grok-mcp')}
New-Item -ItemType Directory -Force -Path $dir | Out-Null
$before=$null
if (Test-Path -LiteralPath $path) {
    if((Get-Item -LiteralPath $path -Force).LinkType) {throw 'Existing MCP link left unchanged.'}
    $before=[IO.File]::ReadAllText($path)
    $data=$before | ConvertFrom-Json
    if ($data -isnot [pscustomobject]) {throw 'Unexpected Grok MCP config, no changes made.'}
} else { $data=[pscustomobject]@{} }
if ($null -eq $data.mcpServers) { $data | Add-Member -NotePropertyName mcpServers -NotePropertyValue ([pscustomobject]@{}) -Force }
if ($data.mcpServers -isnot [pscustomobject]) {throw 'Unexpected mcpServers field, left unchanged.'}
$old=$data.mcpServers.$serverName
if($old){
    $roots=Join-Path $base 'desktop'
    if($old.command -notmatch ('^'+[regex]::Escape($roots)+'\\\d+\.\d+\.\d+\\AgentDesk\.exe$') -or ($old.args -join ' ') -ne '--grok-mcp'){
        throw 'A different MCP server is using this name. No changes made.'
    }
    if($old.command -eq $program) {Write-Host 'Grok Build MCP is already registered.';return}
    $old.command=$program
} else { $data.mcpServers | Add-Member -NotePropertyName $serverName -NotePropertyValue $entry }
$temp=Join-Path $dir ('dialogue-'+[guid]::NewGuid().ToString('N')+'.tmp')
[IO.File]::WriteAllText($temp,($data | ConvertTo-Json -Depth 100),$utf8)
if ($null -ne $before) {
    if([IO.File]::ReadAllText($path) -cne $before){throw 'MCP config changed while being edited.'}
    $backup=Join-Path $base ('grok-mcp-'+(Get-Date -Format 'yyyyMMdd-HHmmss-fff')+'.json.bak')
    [IO.File]::Replace($temp,$path,$backup)
} else {[IO.File]::Move($temp,$path)}
$check=(Get-Content -LiteralPath $path -Raw | ConvertFrom-Json).mcpServers.$serverName
if($check.command -ne $program -or ($check.args -join ' ') -ne '--grok-mcp'){throw 'Grok registration check failed.'}
Write-Host 'Registered Grok Build MCP tools. No application was restarted.'
