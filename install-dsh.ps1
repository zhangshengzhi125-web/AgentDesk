[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
$utf8 = New-Object System.Text.UTF8Encoding($false)
$cli = (Get-Command 'codex.exe' -CommandType Application -ErrorAction Stop).Source
$dshHome = if ($env:DSH_HOME) { $env:DSH_HOME } else { Join-Path $env:USERPROFILE '.dsh' }
$profile = Join-Path $dshHome 'profiles\desktop'
$file = Join-Path $profile 'package.json'
$source = Join-Path $PSScriptRoot 'dsh-plugin'
$base = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'AgentDesk'
$package = Join-Path $base 'packages\agentdesk'
$entry = Join-Path $profile 'node_modules\@local\agentdesk'
$id = '@local/agentdesk'
if (!(Test-Path -LiteralPath $file)) {throw 'DSH desktop profile is not initialized.'}
$before = [IO.File]::ReadAllText($file)
$meta = $before | ConvertFrom-Json
if ($meta.name -ne 'dsh-profile-desktop' -or !($meta.dsh.profile.bundles -contains '@deepseek-ai/dsh-desktop-host')) {
    throw 'Unrecognized DSH profile. It has not been changed.'
}
$linkRef = 'link:'+$package.Replace('\','/')
if ($meta.dependencies.$id -and $meta.dependencies.$id -ne $linkRef) { throw 'An unrelated package already uses this name.' }
if (Test-Path -LiteralPath $entry) {
    $item = Get-Item -LiteralPath $entry -Force
    if ($item.LinkType -ne 'Junction' -or [string]$item.Target -ne $package) {throw 'Existing package path left untouched.'}
}
if (Test-Path -LiteralPath $package) {
    $existing = Get-Item -LiteralPath $package -Force
    if ($existing.LinkType -or !(Test-Path -LiteralPath "$package\package.json") -or
       (Get-Content -LiteralPath "$package\package.json" -Raw | ConvertFrom-Json).name -ne $id) {throw 'Existing local directory left untouched.'}
}
New-Item -ItemType Directory -Path $package,(Split-Path $entry -Parent) -Force | Out-Null
$files = @('icon.svg','events.js','archive.js','project-git.js','workspaces.js','ledger.js','outbox.js','xiaoge.js','tasks.js','projects.js','control.js','control-schema.json','project-format.js','codex.js','grok.js','work.js','meeting.js','hub.js','bridge.js','client.js','index.js','cordis.patch.yml','package.json')
if ((Test-Path -LiteralPath "$package\package.json") -and (Get-FileHash -LiteralPath "$package\package.json").Hash -ne (Get-FileHash -LiteralPath "$source\package.json").Hash) {
    $archive=Join-Path $base ('previous-bridge-'+(Get-Date -Format 'yyyyMMdd-HHmmss-fff'))
    New-Item -ItemType Directory -Path $archive | Out-Null
    foreach ($part in ($files+@('local.json'))) {
        if (Test-Path -LiteralPath "$package\$part") {Copy-Item -LiteralPath "$package\$part" -Destination $archive}
    }
    Write-Host "Previous DSH plugin saved in: $archive"
}
foreach ($part in $files) {
    $from=Join-Path $source $part
    $to=Join-Path $package $part
    if (!(Test-Path -LiteralPath $to) -or (Get-FileHash -LiteralPath $from).Hash -ne (Get-FileHash -LiteralPath $to).Hash) {
        $next=Join-Path $package ('update-'+[guid]::NewGuid().ToString('N')+'.tmp')
        Copy-Item -LiteralPath $from -Destination $next
        if (Test-Path -LiteralPath $to) {[IO.File]::Replace($next,$to,[System.Management.Automation.Language.NullString]::Value)} else {[IO.File]::Move($next,$to)}
    }
    if ((Get-FileHash -LiteralPath $from).Hash -ne (Get-FileHash -LiteralPath $to).Hash) { throw "File mismatch: $part" }
}
$grok = (Get-Command 'grok.exe' -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1).Source
$settings=@{codex=$cli;grok=$grok}
$spec = (Get-Content -LiteralPath (Join-Path $PSScriptRoot 'tools\xiaoge.json') -Raw -Encoding UTF8 | ConvertFrom-Json)
$python = Get-Command 'python.exe' -All -CommandType Application -ErrorAction SilentlyContinue | Where-Object {$_.Source -notmatch '\\WindowsApps\\'} | Select-Object -First 1
if ($env:AGENTDESK_XIAOGE_SCRIPT) { $spec.script=$env:AGENTDESK_XIAOGE_SCRIPT }
if ($spec.script) {
    $digest = if ($python -and (Test-Path -LiteralPath $spec.script -PathType Leaf)) {
        (Get-FileHash -LiteralPath $spec.script -Algorithm SHA256).Hash.ToLowerInvariant()
    }
    if ($digest -and $digest -in @($spec.sha256, $spec.legacySha256)) {
        $settings.xiaoge = @{script=$spec.script;python=$python.Source;sha256=$digest}
        if ($digest -eq $spec.legacySha256) {
            Write-Warning 'Legacy Xiaoge script detected. Explicit prohibitions may block reviews. See tools/update-xiaoge.py before upgrading.'
        }
        Write-Host 'Xiaoge local inbox adapter checked. No task has been submitted.'
    } else {
        Write-Warning 'Xiaoge was not configured. Check Python, the script path and the supported SHA-256 digests.'
    }
}
[IO.File]::WriteAllText((Join-Path $package 'local.json'),($settings|ConvertTo-Json),$utf8)
if (!(Test-Path -LiteralPath $entry)) {
    New-Item -ItemType Junction -Path $entry -Target $package | Out-Null
}
if (!(Test-Path -LiteralPath "$entry\index.js")) {throw 'DSH plugin link validation failed.'}
if (!($meta.dsh.profile.bundles -contains $id) -or !$meta.dependencies.$id) {
    $meta.dependencies | Add-Member -MemberType NoteProperty -Name $id -Value $linkRef -Force
    if (!($meta.dsh.profile.bundles -contains $id)) { $meta.dsh.profile.bundles += @($id) }
    $backup = Join-Path $base ('desktop-package-' + (Get-Date -Format 'yyyyMMdd-HHmmss-fff') + '.json.bak')
    $temp = Join-Path $profile ('agentdesk-' + [guid]::NewGuid().ToString('N') + '.tmp')
    [IO.File]::WriteAllText($temp,($meta|ConvertTo-Json -Depth 50),$utf8)
    if ([IO.File]::ReadAllText($file) -cne $before) {throw 'DSH profile changed concurrently. Please retry.'}
    [IO.File]::Replace($temp,$file,$backup)
    Write-Host "Backup: $backup"
}
$verify=Get-Content -LiteralPath $file -Raw | ConvertFrom-Json
if (($verify.dsh.profile.bundles -notcontains $id) -or $verify.dependencies.$id -ne $linkRef) {throw 'Registration check failed.'}
Write-Host "DSH desktop package installed and verified: $entry"
Write-Host 'Use the DSH toolbar refresh button to reload the plugin when ready. No running process was restarted.'
