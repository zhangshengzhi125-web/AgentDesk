# Build only the test entry point; never start the desktop or invoke an installer.
$ErrorActionPreference='Stop'
$root=Split-Path -Parent $PSScriptRoot
$temp=[IO.Path]::GetFullPath([IO.Path]::GetTempPath())
$leaf='AgentDesk service-'+[guid]::NewGuid().ToString('N')
$trial=Join-Path $temp $leaf
$desktop=Join-Path $trial 'desktop'
$service=Join-Path $desktop 'service'
$runner=Join-Path $desktop 'ServiceLinkChecks.exe'
$null=New-Item -ItemType Directory -Path $trial
try {
    $null=New-Item -ItemType Directory -Path $desktop
    $null=New-Item -ItemType Directory -Path $service
    # Read the literal runtime manifest, without evaluating the installation script.
    $installer=Get-Content -LiteralPath (Join-Path $root 'install-desktop.ps1') -Raw -Encoding UTF8
    $manifest=[regex]::Match($installer,'(?m)^\s*foreach\s*\(\$part in ([^)\r\n]+)\)\s*\{')
    if (!$manifest.Success) {throw 'Desktop service manifest not found.'}
    foreach ($item in $manifest.Groups[1].Value.Split(',')) {
        if($item.Trim() -cnotmatch "^'([a-z0-9-]+\.(?:js|json))'$"){throw 'Invalid runtime manifest entry.'}
        $name=$Matches[1]
        Copy-Item -LiteralPath (Join-Path $root "dsh-plugin\$name") -Destination (Join-Path $service $name)
    }
    $framework=Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319'
    $flags=@('/nologo','/codepage:65001','/warnaserror+','/r:System.Xaml.dll','/r:System.Web.Extensions.dll',
        '/r:System.Security.dll','/r:System.Windows.Forms.dll','/target:exe','/main:ServiceLinkChecks',"/out:$runner")
    foreach ($dll in 'WindowsBase','PresentationCore','PresentationFramework','UIAutomationClient','UIAutomationTypes') {
        $flags += "/r:$framework\WPF\$dll.dll"
    }
    $sources=@(Get-ChildItem -LiteralPath (Join-Path $root 'src') -Filter '*.cs' -File | ForEach-Object {$_.FullName})
    & (Join-Path $framework 'csc.exe') @flags @sources (Join-Path $PSScriptRoot 'ServiceLinkChecks.cs')
    if($LASTEXITCODE){throw 'ServiceLink test compilation failed.'}
    & $runner
    if($LASTEXITCODE){throw 'ServiceLink test failed.'}
} finally {
    $folder=Get-Item -LiteralPath $trial -Force
    if ($folder.FullName -ne [IO.Path]::GetFullPath((Join-Path $temp $leaf)) -or
        $folder.Name -cnotmatch '^AgentDesk service-[0-9a-f]{32}$' -or
        ($folder.Attributes -band [IO.FileAttributes]::ReparsePoint)) {throw 'Refusing to clean an unexpected directory.'}
    if(Test-Path -LiteralPath (Join-Path $trial 'data\AgentDesk\service.json')){throw "Service still has a descriptor. Isolated directory preserved: $trial"}
    Remove-Item -LiteralPath $folder.FullName -Recurse -Force
}
