[CmdletBinding()]
param(
    [string]$ApplicationRoot = (Split-Path $PSScriptRoot -Parent),
    [string]$EdgeUserDataRoot = (Join-Path $env:LOCALAPPDATA 'Microsoft/Edge/User Data'),
    [ValidatePattern('^(Default|Profile [0-9]+)$')][string]$Profile = 'Default'
)
$ErrorActionPreference = 'Stop'
$id = 'gdejildelbenfhefjohighebigmnmame'
$resource = 'resources/math-academy-extension/'

function Get-LocalDirectory([string]$directory) {
    $resolved = (Resolve-Path -LiteralPath $directory).ProviderPath
    if ($resolved -notmatch '^[A-Za-z]:\\.+' -or !(Test-Path -LiteralPath $resolved -PathType Container)) {
        throw 'Expected an existing directory on a local Windows drive.'
    }
    for ($parent = [IO.DirectoryInfo]::new($resolved); $parent; $parent = $parent.Parent) {
        if ($parent.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "Linked directory refused: $resolved" }
    }
    return $resolved.TrimEnd('\')
}

function Get-ExtensionFiles([string]$root, [string]$directory = $root) {
    foreach ($item in Get-ChildItem -LiteralPath $directory -Force) {
        if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "Linked package entry refused: $($item.Name)" }
        if ($item.PSIsContainer) {
            Get-ExtensionFiles $root $item.FullName
        } else {
            $item.FullName.Substring($root.Length + 1).Replace('\', '/')
        }
    }
}

function Get-Sha256([string]$file) {
    $stream = [IO.File]::OpenRead($file)
    $algorithm = [Security.Cryptography.SHA256]::Create()
    try {
        return [BitConverter]::ToString($algorithm.ComputeHash($stream)).Replace('-', '')
    } finally {
        $algorithm.Dispose()
        $stream.Dispose()
    }
}

$app = Get-LocalDirectory $ApplicationRoot
$source = Get-LocalDirectory (Join-Path $app $resource)
$package = Get-Content -LiteralPath (Join-Path $app 'program-manifest.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$files = @{}
foreach ($entry in $package.files | Where-Object path -Like "$resource*") {
    $name = $entry.path.Substring($resource.Length)
    # Packaged license files can have no extension. Require nonempty safe
    # path segments and reject Windows-normalized trailing or repeated dots.
    if ($name -notmatch '^([a-zA-Z0-9_-]+/)*[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)*$' -or
        $entry.sha256 -notmatch '^[a-f0-9]{64}$' -or $files.ContainsKey($name)) { throw 'Invalid packaged extension manifest.' }
    $files[$name] = $entry.sha256
}
$sourceFiles = @(Get-ExtensionFiles $source)
if (!$files.ContainsKey('manifest.json') -or @($files.Keys | Where-Object { $_ -notin $sourceFiles }).Count) {
    throw 'Packaged extension files do not match the program manifest.'
}
foreach ($name in $files.Keys) {
    if ((Get-Sha256 (Join-Path $source $name)) -ine $files[$name]) {
        throw "Packaged extension checksum mismatch: $name"
    }
}
$bundle = Get-Content -LiteralPath (Join-Path $source 'manifest.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$digest = [Security.Cryptography.SHA256]::Create()
try {
    $identityHash = $digest.ComputeHash([Convert]::FromBase64String($bundle.key))
} finally { $digest.Dispose() }
$bundleId = -join ([BitConverter]::ToString($identityHash, 0, 16).Replace('-', '').ToLowerInvariant().ToCharArray() |
    ForEach-Object { [char]([int][char]'a' + [Convert]::ToInt32([string]$_, 16)) })
if ($bundleId -cne $id) { throw 'Unexpected packaged extension identity.' }

$data = Get-LocalDirectory $EdgeUserDataRoot
$profileRoot = Get-LocalDirectory (Join-Path $data $Profile)
$paths = @(
    foreach ($name in 'Preferences', 'Secure Preferences') {
        $file = Join-Path $profileRoot $name
        if (!(Test-Path -LiteralPath $file -PathType Leaf)) { continue }
        $prefs = Get-Content -LiteralPath $file -Raw -Encoding UTF8 | ConvertFrom-Json
        $extension = $prefs.extensions.settings.$id
        if (!$extension) { continue }
        # Chromium distinguishes the extensions page (4) and command-line (8) unpacked locations.
        if ($extension.location -notin 4,8 -or $extension.path -notmatch '^[A-Za-z]:[\\/]') {
            throw 'Edge does not have a locally unpacked AnnotationCapture extension in this profile.'
        }
        Get-LocalDirectory $extension.path
    }
)
$targets = @($paths | Select-Object -Unique)
if ($targets.Count -ne 1) { throw 'Could not identify one loaded AnnotationCapture extension folder in this Edge profile.' }
$target = $targets[0]
$installed = Get-Content -LiteralPath (Join-Path $target 'manifest.json') -Raw -Encoding UTF8 | ConvertFrom-Json
if ($installed.key -cne $bundle.key) { throw 'The Edge folder belongs to a different extension.' }
if ([version]$installed.version -gt [version]$bundle.version) { throw 'Edge points to a newer extension than this desktop package.' }

$state = 'current-files'
$backup = $null
if ($target -ne $source) {
    if ($source.StartsWith("$target\", [StringComparison]::OrdinalIgnoreCase) -or
        $target.StartsWith("$app\", [StringComparison]::OrdinalIgnoreCase) -or
        $profileRoot.StartsWith("$target\", [StringComparison]::OrdinalIgnoreCase)) {
        throw 'The registered Edge folder overlaps the desktop installation or browser profile.'
    }
    $oldFiles = @(Get-ExtensionFiles $target)
    if (@($oldFiles | Where-Object { !$files.ContainsKey($_) }).Count) {
        throw 'The registered Edge folder contains files outside the packaged extension.'
    }
    $changed = $oldFiles.Count -ne $files.Count
    foreach ($name in $oldFiles) {
        if ((Get-Sha256 (Join-Path $target $name)) -ine $files[$name]) { $changed = $true }
    }
    if ($changed) {
        $suffix = [guid]::NewGuid().ToString('N')
        $staging = "$target.ac-stage-$suffix"
        $backup = "$target.ac-backup-$suffix"
        [IO.Directory]::CreateDirectory($staging) | Out-Null
        foreach ($name in $files.Keys) {
            $next = Join-Path $staging $name
            [IO.Directory]::CreateDirectory((Split-Path $next -Parent)) | Out-Null
            Copy-Item -LiteralPath (Join-Path $source $name) -Destination $next
            if ((Get-Sha256 $next) -ine $files[$name]) { throw "Staged extension checksum mismatch: $name" }
        }
        [IO.Directory]::Move($target, $backup)
        try {
            [IO.Directory]::Move($staging, $target)
        } catch {
            [IO.Directory]::Move($backup, $target)
            throw
        }
        $state = 'files-replaced'
    }
}
[pscustomobject]@{
    status = $state
    profile = $Profile
    path = $target
    previousFileVersion = $installed.version
    fileVersion = $bundle.version
    reloadNeeded = $true
    backup = $backup
} | ConvertTo-Json
