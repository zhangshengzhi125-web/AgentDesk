$ErrorActionPreference='Stop'
$root=Split-Path -Parent $PSScriptRoot
$old=$env:CODEX_HOME
try {
    $env:CODEX_HOME=Join-Path $root ('.build\settings-'+[guid]::NewGuid().ToString('N'))
    $version=(Get-Content -LiteralPath "$root\plugins\agentdesk\plugin.json" -Raw | ConvertFrom-Json).version
    $dir=Join-Path $env:CODEX_HOME "plugins\cache\agentdesk-local\agentdesk\$version"
    New-Item -Path $dir -ItemType Directory -Force|Out-Null
    Copy-Item -LiteralPath "$root\plugins\agentdesk\AgentDesk.exe" -Destination $dir
    $conf=Join-Path $env:CODEX_HOME 'config.toml'
    $script=Join-Path $root 'tools\codex-wait.ps1'
    $sample='# sample'+[Environment]::NewLine+'[mcp_servers.dsh_other]'+[Environment]::NewLine+'command = "sample"'
    [IO.File]::WriteAllText($conf,$sample)
    & $script -Mode Refresh
    if([IO.File]::ReadAllText($conf) -cne $sample){throw 'Unexpected opt-in'}
    & $script -Mode Enable
    $set=[IO.File]::ReadAllText($conf)
    if(!$set.StartsWith($sample) -or !$set.Contains('tool_timeout_sec = 43200')){throw 'Missing timeout'}
    & $script -Mode Refresh
    & $script -Mode Enable
    if([IO.File]::ReadAllText($conf) -cne $set){throw 'Enable not idempotent'}
    $mutated=$set.Replace("$version\AgentDesk.exe","1.2.3\AgentDesk.exe")
    [IO.File]::WriteAllText($conf,$mutated)
    & $script -Mode Refresh
    if([IO.File]::ReadAllText($conf) -cne $set){throw 'Update did not follow version'}
    & $script -Mode Disable
    if([IO.File]::ReadAllText($conf) -cne $sample){throw 'Restore failed'}
    $nested='[mcp_servers]'+[Environment]::NewLine
    foreach ($foreign in @('[mcp_servers.dsh]','[mcp_servers."dsh"]',$set.Replace('43200','15'),
        ([string][char]0xFEFF+'[mcp_servers.dsh]'), ($nested+'dsh = { command = "sample" }'),
        ($nested+'"dsh".command = "sample"'), 'mcp_servers = { dsh = { command = "sample" } }')) {
        [IO.File]::WriteAllText($conf,$foreign)
        $blocked=$false
        try {& $script -Mode Enable} catch {$blocked=$true}
        if(!$blocked -or [IO.File]::ReadAllText($conf) -cne $foreign){throw 'Conflict not protected'}
    }
    Write-Output 'PASS: opt-in only, idempotent config, version update, reversible and foreign entries protected'
} finally { $env:CODEX_HOME=$old }
