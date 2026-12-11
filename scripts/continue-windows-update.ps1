# Run as the original Windows user.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$ApplicationRoot,
    [Parameter(Mandatory)][string]$DataRoot,
    [Parameter(Mandatory)][string]$PackagePath,
    [Parameter(Mandatory)][ValidatePattern('^\d+\.\d+\.\d+$')][string]$Version,
    [Parameter(Mandatory)][ValidatePattern('^[a-f0-9]{64}$')][string]$Sha256,
    [Parameter(Mandatory)][ValidateRange(1,1073741823)][long]$Size,
    [switch]$QuitRunningApplication,
    [switch]$PrepareOnly
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression.FileSystem
$app = (Resolve-Path -LiteralPath $ApplicationRoot).ProviderPath
$data = (Resolve-Path -LiteralPath $DataRoot).ProviderPath
$package = (Resolve-Path -LiteralPath $PackagePath).ProviderPath
$exe = Join-Path $app 'AnnotationCapture.exe'
$settingsFile = Join-Path $data 'annotation-settings.json'
if (!(Test-Path -LiteralPath $exe -PathType Leaf) -or !(Test-Path -LiteralPath $settingsFile -PathType Leaf)) {
    throw 'The original program or settings could not be identified.'
}
$settings = Get-Content -LiteralPath $settingsFile -Raw -Encoding UTF8 | ConvertFrom-Json
$archive = if ($settings.archiveRoot) { $settings.archiveRoot } else { Join-Path $data 'Archive' }
if (![IO.Path]::IsPathRooted($archive)) { throw 'The original archive path is invalid.' }
$currentManifest = Get-Content -LiteralPath (Join-Path $app 'program-manifest.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$current = $currentManifest.version
if ([version]$current -ge [version]$Version) { throw 'The verified package must be newer than the installation.' }
function Get-InstalledProcess {
    Get-Process -Name AnnotationCapture -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $exe }
}
function Assert-ExitSupported {
    if (!$QuitRunningApplication) { throw 'Exit AnnotationCapture normally before continuing.' }
    if ($currentManifest.quitForUpdate -ne $true) { throw 'The running version has no CLI exit. Use its built-in updater.' }
}
if (Get-InstalledProcess) { Assert-ExitSupported }
$updates = Join-Path $data 'Updates'
foreach ($path in @($app, $data, $updates)) {
    if ((Test-Path -LiteralPath $path) -and ((Get-Item -LiteralPath $path -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        throw 'The program, data and update directories must be direct paths.'
    }
}
$mutex = [Threading.Mutex]::new($false,'Local\AnnotationCaptureOfflineUpdate')
$lockHeld = $false
try {
    $lockHeld = $mutex.WaitOne(0)
    if (!$lockHeld) { throw 'An offline update is already running in this session.' }
    if ((Get-Item -LiteralPath $package).Length -ne $Size -or (Get-FileHash -LiteralPath $package -Algorithm SHA256).Hash -ine $Sha256) {
        throw 'The package does not match the independently obtained release SHA-256 and size.'
    }
    $tx = Join-Path $updates ([guid]::NewGuid())
    $null = New-Item -ItemType Directory -Path $tx -Force
    $zip = Join-Path $tx 'update.zip'
    Copy-Item -LiteralPath $package -Destination $zip
    if ((Get-Item -LiteralPath $zip).Length -ne $Size -or (Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash -ine $Sha256) {
        throw 'The staged copy failed verification.'
    }
    $worker = Join-Path $tx 'update-worker.ps1'
    $container = [IO.Compression.ZipFile]::OpenRead($zip)
    try {
        $entry = $container.GetEntry('resources/update-worker.ps1')
        if (!$entry -or $entry.Length -gt 1MB) { throw 'The release does not contain a valid update worker.' }
        [IO.Compression.ZipFileExtensions]::ExtractToFile($entry,$worker)
    } finally { $container.Dispose() }
    $request = Join-Path $tx 'request.json'
    @{
        version=$Version; currentVersion=$current; appRoot=$app; dataRoot=$data; archiveRoot=$archive;
        zip=$zip; sha256=$Sha256.ToLowerInvariant(); parentPid=0; offline=$true; transaction=$tx
    } | ConvertTo-Json | Set-Content -LiteralPath $request -Encoding UTF8
    $winPS = Join-Path $env:SystemRoot 'System32/WindowsPowerShell/v1.0/powershell.exe'
    $workerArgs = @('-NoLogo','-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',$worker)
    & $winPS @workerArgs -Mode Prepare -RequestPath $request
    if ($LASTEXITCODE -ne 0) { throw 'The update worker rejected the candidate or original profile.' }
    if ($PrepareOnly) { return $request }
    if (Get-InstalledProcess) {
        Assert-ExitSupported
        Start-Process -FilePath $exe -ArgumentList '--quit-for-update' -WindowStyle Hidden
        $deadline = [DateTime]::UtcNow.AddSeconds(15)
        while (Get-InstalledProcess) {
            if ([DateTime]::UtcNow -ge $deadline) { throw 'AnnotationCapture did not exit. Finish any open capture, whiteboard or recognition before retrying.' }
            Start-Sleep -Milliseconds 200
        }
    }
    & $winPS @workerArgs -Mode Apply -RequestPath $request
    $receipt = Join-Path $tx 'receipt.json'
    if ($LASTEXITCODE -ne 0) { throw "Offline upgrade failed. Transaction directory $tx" }
    Get-Content -LiteralPath $receipt -Raw -Encoding UTF8
} finally {
    if ($lockHeld) { $mutex.ReleaseMutex() }
    $mutex.Dispose()
}
