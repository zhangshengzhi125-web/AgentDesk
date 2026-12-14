[CmdletBinding()]
param([ValidateSet('Enable','Disable','Refresh')][string]$Mode='Refresh')
$ErrorActionPreference='Stop'
$root=Split-Path -Parent $PSScriptRoot
$codexHome=if ($env:CODEX_HOME) {$env:CODEX_HOME} else {Join-Path $env:USERPROFILE '.codex'}
$path=Join-Path $codexHome 'config.toml'
$utf8=New-Object System.Text.UTF8Encoding($false,$true)
if (!(Test-Path -LiteralPath $path -PathType Leaf)) {
    if ($Mode -ne 'Enable') {return}
    throw 'Install the local plugin first. No Codex configuration was found.'
}
$original=$utf8.GetString([IO.File]::ReadAllBytes($path))
$begin='# BEGIN agentdesk managed wait'
$end='# END agentdesk managed wait'
$present=$original.Contains($begin)
if (!$present -and $Mode -ne 'Enable') {return}
if ((Get-Item -LiteralPath $path -Force).LinkType) {throw 'Linked config left unchanged.'}
$version=(Get-Content -LiteralPath (Join-Path $root 'plugins\agentdesk\plugin.json') -Raw -Encoding UTF8|ConvertFrom-Json).version
if ($version -notmatch '^\d+\.\d+\.\d+$') {throw 'Unexpected plugin version.'}
$base=Join-Path $codexHome 'plugins\cache\agentdesk-local\agentdesk'
$exe=Join-Path $base "$version\AgentDesk.exe"
if ($exe -match "['\r\n]") {throw 'Unsupported path for TOML literal.'}
$nl=if ($original.Contains([Environment]::NewLine)) {[Environment]::NewLine} else {[string][char]10}
function Get-BridgeWaitBlock([string]$program) {
    return $nl+(@($begin,'[mcp_servers.dsh]',"command = '$program'",'args = ["--mcp"]','tool_timeout_sec = 43200',$end,'') -join $nl)
}
$block=Get-BridgeWaitBlock $exe
$updated=$original
if ($present) {
    $pattern=[regex]::Escape((Get-BridgeWaitBlock (Join-Path $base 'VERSION\AgentDesk.exe'))).Replace('VERSION','\d+\.\d+\.\d+')
    $found=[regex]::Matches($original,$pattern)
    if ($found.Count -ne 1) {throw 'The managed section was edited. Left unchanged.'}
    $updated=$original.Remove($found[0].Index,$found[0].Length)
}
# Accept unrelated tables, but never append a second transport or extend a
# sealed inline table. Strip a possible BOM for detection only.
$scan=$updated.TrimStart([char]0xFEFF)
$conflict=$updated.Contains($begin) -or $updated.Contains($end)
$inServers=$false
foreach ($line in ($scan -split '\r?\n')) {
    if ($line -match '^\s*\[') {
        $inServers=$line -match '^\s*\[\s*["'']?mcp_servers["'']?\s*\]'
    }
    if ($line -match '^\s*(?:\[{1,2}\s*)?["'']?mcp_servers["'']?\s*(?:=|\.\s*["'']?dsh["'']?\s*[\].=])' -or
        ($inServers -and $line -match '^\s*["'']?dsh["'']?\s*[.=]')) {
        $conflict=$true
        break
    }
}
if ($conflict) {
    throw 'An existing dsh entry or conflicting section was left unchanged.'
}
if ($Mode -ne 'Disable') {
    $source=Join-Path $root 'plugins\agentdesk\AgentDesk.exe'
    if ((Get-FileHash -LiteralPath $source).Hash -ne (Get-FileHash -LiteralPath $exe).Hash) {throw 'Install this plugin version before enabling the wait limit.'}
    if ($present) {$updated=$updated.Insert($found[0].Index,$block)} else {$updated+=$block}
}
if ($original -ceq $updated) {return}
$tag=[Guid]::NewGuid().ToString('N')
$backup=Join-Path $codexHome "config-before-agentdesk-wait-$tag.toml.bak"
$temp=Join-Path $codexHome "config-agentdesk-wait-$tag.tmp"
if ($original -cne $utf8.GetString([IO.File]::ReadAllBytes($path))) {throw 'Configuration changed concurrently. No replacement made.'}
try {
    [IO.File]::WriteAllBytes($temp,$utf8.GetBytes($updated))
    if ($original -cne $utf8.GetString([IO.File]::ReadAllBytes($path))) {throw 'Configuration changed concurrently. No replacement made.'}
    [IO.File]::Replace($temp,$path,$backup)
} finally {
    if ([IO.File]::Exists($temp)) {[IO.File]::Delete($temp)}
}
Write-Host "Codex dsh configuration backup: $backup"
if ($Mode -eq 'Disable') {Write-Host 'Removed the separate dsh service. Plugin defaults apply on reload.'}
else {Write-Host 'Codex dsh tool timeout: 43200 seconds. Reload Codex to use this setting.'}
