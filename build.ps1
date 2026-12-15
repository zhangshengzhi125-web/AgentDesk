# Windows 10/11, .NET Framework 4.8. No NuGet or SDK download.
param([switch]$DesktopOnly)
$ErrorActionPreference = 'Stop'
Push-Location -LiteralPath $PSScriptRoot
try {
    $framework = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319'
    $compiler = Join-Path $framework 'csc.exe'
    $plugin = 'plugins\agentdesk'
    $flags = @('/nologo','/codepage:65001','/optimize+','/warnaserror+','/r:System.Xaml.dll','/r:System.Web.Extensions.dll','/r:System.Security.dll','/r:System.Windows.Forms.dll')
    foreach ($dll in 'WindowsBase','PresentationCore','PresentationFramework','UIAutomationClient','UIAutomationTypes') {
        $flags += "/r:$framework\WPF\$dll.dll"
    }
    New-Item -ItemType Directory -Force -Path '.build',"$plugin\assets" | Out-Null
    & $compiler @flags /out:.build\MakeIcon.exe tools\MakeIcon.cs
    if ($LASTEXITCODE) { throw 'Icon compilation failed.' }
    & '.\.build\MakeIcon.exe' "$plugin\assets\bridge.png" '.build\bridge.ico'
    if ($LASTEXITCODE) { throw 'Icon generation failed.' }

    $sources = @(Get-ChildItem -LiteralPath 'src' -Filter '*.cs' -File | ForEach-Object { $_.FullName })
    $flags += @('/resource:src\ProjectWindow.xaml,ProjectWindow.xaml','/resource:src\TaskWindow.xaml,TaskWindow.xaml','/resource:src\WorkWindow.xaml,WorkWindow.xaml','/resource:src\Window.xaml,Window.xaml','/resource:src\LiveWindow.xaml,LiveWindow.xaml','/resource:src\MeetingWindow.xaml,MeetingWindow.xaml',"/resource:$plugin\assets\bridge.png,bridge.png",'/win32icon:.build\bridge.ico')
    $flags += @('/resource:src\ServiceWindow.xaml,ServiceWindow.xaml','/resource:src\ControlWindow.xaml,ControlWindow.xaml','/resource:dsh-plugin\control-schema.json,control-schema.json')
    $desktop = 'desktop'
    New-Item -ItemType Directory -Force -Path $desktop | Out-Null
    & $compiler @flags /target:winexe "/out:$desktop\AgentDesk.exe" @sources
    if ($LASTEXITCODE) { throw 'Bridge compilation failed.' }
    & $compiler @flags /target:exe /main:BridgeChecks /out:.build\Checks.exe @sources tests\Checks.cs tests\ProjectChecks.cs tests\ControlChecks.cs tests\ServiceChecks.cs
    if ($LASTEXITCODE) { throw 'Test compilation failed.' }
    Copy-Item -LiteralPath "$plugin\chat.patch.yml" -Destination '.build\chat.patch.yml'
    & .\.build\Checks.exe
    if ($LASTEXITCODE) { throw 'Tests failed.' }
    # Keep both entry points on the same release unless only building the desktop.
    if (!$DesktopOnly) {
        Copy-Item -LiteralPath "$desktop\AgentDesk.exe" -Destination "$plugin\AgentDesk.exe"
    }
    Write-Host "Built $desktop\AgentDesk.exe"
} finally { Pop-Location }
