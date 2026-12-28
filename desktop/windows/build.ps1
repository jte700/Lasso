# Build on Windows with PowerShell 7 and the .NET 8 SDK.
# The published app includes .NET, Node, and Windows-native production packages.
[CmdletBinding()]
param(
    [ValidateSet('x64', 'arm64')][string]$Architecture = 'x64',
    [ValidateSet('Release', 'Debug')][string]$Configuration = 'Release',
    [switch]$SkipTests,
    # Skips only the shared server's test suite, which the release workflow
    # runs once on macOS; the Windows tests and the packaged smoke test still run.
    [switch]$SkipServerTests,
    [switch]$NoArchive,
    # The version Windows shows for Lasso.exe, from the release tag when there is one.
    [string]$Version = ''
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
if (-not $IsWindows) { throw 'Run this script in PowerShell 7 on Windows.' }
$Root = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
$BuildRoot = Join-Path $Root 'dist/windows'
$Output = Join-Path $BuildRoot "Lasso-win-$Architecture"
$Stage = Join-Path $BuildRoot ('.stage-' + [Guid]::NewGuid().ToString('N'))
$Cache = Join-Path $BuildRoot '.cache'
$RuntimeLock = Get-Content (Join-Path $PSScriptRoot 'runtime-lock.json') -Raw | ConvertFrom-Json
$OriginalPath = $env:PATH
New-Item -ItemType Directory -Force -Path $Stage, $Cache | Out-Null

function Assert-Exit([string]$Operation) {
    if ($LASTEXITCODE -ne 0) { throw "$Operation failed with exit code $LASTEXITCODE." }
}
function Get-NodeRuntime([string]$TargetArchitecture) {
    $Entry = $RuntimeLock.archives.$TargetArchitecture
    $Archive = Join-Path $Cache $Entry.file
    if (-not (Test-Path $Archive)) {
        Invoke-WebRequest -Uri "https://nodejs.org/dist/v$($RuntimeLock.nodeVersion)/$($Entry.file)" -OutFile $Archive
    }
    $Actual = (Get-FileHash $Archive -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($Actual -ne $Entry.sha256) {
        Remove-Item $Archive -Force
        throw "Node runtime checksum mismatch for $($Entry.file). The unverified download was removed."
    }
    $Folder = Join-Path $Cache "node-v$($RuntimeLock.nodeVersion)-win-$TargetArchitecture"
    # Always extract the verified archive; do not trust an old extracted cache.
    if (Test-Path $Folder) { Remove-Item $Folder -Recurse -Force }
    Expand-Archive $Archive -DestinationPath $Cache -Force
    return $Folder
}

try {
    $null = Get-Command dotnet -ErrorAction Stop
    $HostArchitecture = [System.Runtime.InteropServices.RuntimeInformation]::OSArchitecture.ToString().ToLowerInvariant()
    if ($HostArchitecture -notin @('x64', 'arm64')) { throw 'A 64-bit Windows build machine is required.' }
    $HostNode = Get-NodeRuntime $HostArchitecture
    $TargetNode = if ($Architecture -eq $HostArchitecture) { $HostNode } else { Get-NodeRuntime $Architecture }
    $env:PATH = "$HostNode;$OriginalPath"
    $Node = Join-Path $HostNode 'node.exe'
    $NpmCli = Join-Path $HostNode 'node_modules/npm/bin/npm-cli.js'
    $App = Join-Path $Stage 'app'
    New-Item -ItemType Directory -Force -Path $App | Out-Null

    # Explicit allowlist: never bundle .lasso-data, credentials, .git, logs,
    # internal eval/benchmark scripts, raw .swift sources, or dev node_modules.
    foreach ($Item in @('src', 'public', 'migrations', 'package.json', 'package-lock.json')) {
        Copy-Item (Join-Path $Root $Item) -Destination $App -Recurse
    }
    $AppScripts = Join-Path $App 'scripts'
    New-Item -ItemType Directory -Force -Path $AppScripts | Out-Null
    Copy-Item (Join-Path $Root 'scripts/locate-pdf-figure-page.js') -Destination (Join-Path $AppScripts 'locate-pdf-figure-page.js')
    # The app registrations connected apps sign in with, when this build has its
    # own. Without them, the Connect window asks for one the first time.
    if ($env:LASSO_MICROSOFT_CLIENT_ID -or $env:LASSO_GOOGLE_CLIENT_ID -or $env:LASSO_DROPBOX_CLIENT_ID) {
        function Given([string]$Value) { if ($Value) { $Value } else { $null } }
        [ordered]@{
            microsoft = [ordered]@{ clientId = Given $env:LASSO_MICROSOFT_CLIENT_ID }
            google = [ordered]@{ clientId = Given $env:LASSO_GOOGLE_CLIENT_ID; clientSecret = Given $env:LASSO_GOOGLE_CLIENT_SECRET }
            dropbox = [ordered]@{ clientId = Given $env:LASSO_DROPBOX_CLIENT_ID }
        } | ConvertTo-Json | Set-Content -Path (Join-Path $App 'connector-apps.json') -Encoding utf8NoBOM
    }
    & $Node $NpmCli ci --prefix $App --omit=dev --include=optional "--os=win32" "--cpu=$Architecture" --no-audit --no-fund
    Assert-Exit 'Installing Windows production dependencies'
    if (-not (Test-Path (Join-Path $App 'node_modules/web-ifc/web-ifc-node.wasm'))) { throw 'Offline IFC engine was not installed.' }
    if (-not (Test-Path (Join-Path $App "node_modules/@napi-rs/canvas-win32-$Architecture-msvc"))) { throw 'Windows PDF renderer was not installed for the target architecture.' }

    if (-not $SkipTests) {
        if ($Architecture -ne $HostArchitecture) { throw 'Cross-architecture packaging requires -SkipTests; validate that artifact on a native Windows machine before release.' }
        if (-not $SkipServerTests) {
            # From the checkout, as on a Mac: the tests also use the website's
            # functions, scripts and development packages the app never carries.
            # A test file that leaves something running is ended with its tests,
            # so it cannot hold up the files after it.
            Push-Location $Root
            try {
                & $Node $NpmCli ci --no-audit --no-fund
                Assert-Exit 'Installing development dependencies'
                & $Node --disable-warning=ExperimentalWarning --test --test-force-exit
                Assert-Exit 'Application tests'
            } finally { Pop-Location }
        }
        & dotnet run --project (Join-Path $PSScriptRoot 'Assist/tests/Lasso.Assist.LogicTests.csproj') --configuration $Configuration
        Assert-Exit 'Windows assist logic tests'
        & dotnet build (Join-Path $PSScriptRoot 'BrowserTests/Lasso.BrowserTests.csproj') --configuration $Configuration
        Assert-Exit 'Windows browser regression harness build'
    }

    $VersionArguments = @()
    if ($Version) {
        $Numeric = ($Version -replace '^v', '') -replace '-.*$', ''
        if ($Numeric -notmatch '^\d+(\.\d+){0,3}$') { throw "The version must look like 1.2.3, not '$Version'." }
        $VersionArguments = @("-p:Version=$Numeric", "-p:InformationalVersion=$($Version -replace '^v', '')")
    }
    & dotnet publish (Join-Path $PSScriptRoot 'Lasso.Windows.csproj') --configuration $Configuration --runtime "win-$Architecture" --self-contained true -p:PublishSingleFile=false -p:PublishTrimmed=false @VersionArguments --output $Stage
    Assert-Exit 'Windows desktop publish'
    $Runtime = Join-Path $Stage 'runtime'
    New-Item -ItemType Directory -Force -Path $Runtime | Out-Null
    Copy-Item (Join-Path $TargetNode 'node.exe') $Runtime
    Copy-Item (Join-Path $TargetNode 'LICENSE') (Join-Path $Runtime 'NODE-LICENSE.txt')
    $Notices = Join-Path $Root 'THIRD_PARTY_NOTICES.txt'
    if (Test-Path $Notices) { Copy-Item $Notices (Join-Path $Stage 'THIRD_PARTY_NOTICES.txt') }
    Copy-Item (Join-Path $PSScriptRoot 'runtime-lock.json') $Stage
    # The `lasso` terminal command, run with the app's own Node.js. Lasso puts this folder on the person's PATH.
    $Bin = Join-Path $Stage 'bin'
    New-Item -ItemType Directory -Force -Path $Bin | Out-Null
    Copy-Item (Join-Path $PSScriptRoot 'lasso-command.cmd') (Join-Path $Bin 'lasso.cmd')

    if (-not $SkipTests) {
        $Smoke = Start-Process -FilePath (Join-Path $Stage 'Lasso.exe') -ArgumentList '--smoke-test' -PassThru
        if (-not $Smoke.WaitForExit(45000)) { $Smoke.Kill($true); throw 'Packaged server smoke test timed out.' }
        if ($Smoke.ExitCode -ne 0) { throw 'Packaged server smoke test failed. See %LOCALAPPDATA%\Lasso\logs\lasso.log.' }
        & (Join-Path $Stage 'bin/lasso.cmd') --help | Out-Null
        Assert-Exit 'Packaged lasso command'
    }
    if (Test-Path $Output) { Remove-Item $Output -Recurse -Force }
    Move-Item $Stage $Output
    if (-not $NoArchive) {
        $Archive = "$Output.zip"
        if (Test-Path $Archive) { Remove-Item $Archive -Force }
        Compress-Archive -Path $Output -DestinationPath $Archive -CompressionLevel Optimal
        $Hash = (Get-FileHash $Archive -Algorithm SHA256).Hash.ToLowerInvariant()
        Set-Content -Path "$Archive.sha256" -Value "$Hash  $([IO.Path]::GetFileName($Archive))" -Encoding utf8NoBOM
        Write-Host "Built $Archive"
    }
    Write-Host "Launch $(Join-Path $Output 'Lasso.exe')"
} finally {
    $env:PATH = $OriginalPath
    if (Test-Path $Stage) { Remove-Item $Stage -Recurse -Force }
}
