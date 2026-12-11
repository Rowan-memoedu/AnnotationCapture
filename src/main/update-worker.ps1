param([ValidateSet('Prepare','Apply','ResolveProfile')][string]$Mode,[string]$RequestPath,[string]$ApplicationRoot)
$ErrorActionPreference='Stop'
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
$env:PSModulePath=Join-Path $PSHOME 'Modules'
Import-Module Microsoft.PowerShell.Utility,Microsoft.PowerShell.Management
Add-Type -AssemblyName System.IO.Compression.FileSystem
function Full([string]$p) { [IO.Path]::GetFullPath($p).TrimEnd('\') }
function Within([string]$p,[string]$root) { (Full $p).StartsWith((Full $root)+'\',[StringComparison]::OrdinalIgnoreCase) }
function Hash([string]$p) { (Get-FileHash -LiteralPath $p -Algorithm SHA256).Hash.ToLowerInvariant() }
function JsonWrite([string]$p,$value) { [IO.File]::WriteAllText($p,($value|ConvertTo-Json -Depth 12),[Text.UTF8Encoding]::new($false)) }
function ProfileFile([string]$root) {
    $identity=("$env:USERDOMAIN\$env:USERNAME").ToLowerInvariant()
    $hasher=[Security.Cryptography.SHA256]::Create()
    try { $key=[BitConverter]::ToString($hasher.ComputeHash([Text.Encoding]::UTF8.GetBytes($identity))).Replace('-','').Substring(0,24).ToLowerInvariant() }
    finally { $hasher.Dispose() }
    Join-Path $root "annotation-profile-$key.json"
}
function ReadProfileArgument([string]$arguments) {
    if ($arguments -match '(?:^|\s)--userData\s+(?:"([^"]+)"|(\S+))') {
        $candidate=if ($Matches[1]) {$Matches[1]} else {$Matches[2]}
        if ([IO.Path]::IsPathRooted($candidate)) { Full $candidate }
    }
}
function ResolveInstalledProfile([string]$root) {
    $exe=Join-Path $root 'AnnotationCapture.exe'
    $binding=ProfileFile $root
    if (Test-Path -LiteralPath $binding -PathType Leaf) {
        $profile=Get-Content -LiteralPath $binding -Raw -Encoding UTF8 | ConvertFrom-Json
        if (!$profile.dataRoot -or ![IO.Path]::IsPathRooted([string]$profile.dataRoot)) { throw 'Invalid installed profile binding' }
        return Full $profile.dataRoot
    }
    $sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    $task=Get-ScheduledTask -TaskName "AnnotationCapture-Logon-$sid" -ErrorAction SilentlyContinue
    $links=@()
    if ($task -and $task.Description -eq 'AnnotationCapture managed login startup v1' -and
        @($task.Actions).Count -eq 1 -and $task.Actions.Execute -eq $exe) {
        $links+=ReadProfileArgument $task.Actions.Arguments
    }
    $shortcut=Join-Path ([Environment]::GetFolderPath('DesktopDirectory')) 'AnnotationCapture.lnk'
    if (Test-Path -LiteralPath $shortcut -PathType Leaf) {
        $link=(New-Object -ComObject WScript.Shell).CreateShortcut($shortcut)
        if ($link.TargetPath -eq $exe) { $links+=ReadProfileArgument $link.Arguments }
    }
    $roots=@($links | Where-Object { $_ } | Sort-Object -Unique)
    if ($roots.Count -gt 1) { throw 'Existing startup entries disagree about the original data directory' }
    if ($roots.Count -eq 1) { return $roots[0] }
    return $null
}
function VerifyProfile($request,[string]$appRoot,[string]$dataRoot) {
    if (!$request.archiveRoot -or ![IO.Path]::IsPathRooted([string]$request.archiveRoot)) { throw 'Invalid archive root' }
    $bound=ResolveInstalledProfile $appRoot
    $settingsFile=Join-Path $dataRoot 'annotation-settings.json'
    $legacyPortable=$request.offline -eq $true -and $request.parentPid -eq 0 -and
        $dataRoot -eq (Join-Path $appRoot 'AnnotationCapture-data') -and
        (Test-Path -LiteralPath $settingsFile -PathType Leaf)
    if (($bound -and $bound -ne $dataRoot) -or (!$bound -and !$request.testMode -and !$legacyPortable)) {
        throw 'Cannot confirm the original installed data directory'
    }
    if (Test-Path -LiteralPath $settingsFile -PathType Leaf) {
        $settings=Get-Content -LiteralPath $settingsFile -Raw -Encoding UTF8 | ConvertFrom-Json
        if ($settings.archiveRoot -and (Full $settings.archiveRoot) -ne (Full $request.archiveRoot)) { throw 'Archive root differs from the original profile' }
    }
}
function ArchiveEntries([string]$directory,[string]$prefix='') {
    foreach ($entry in Get-ChildItem -LiteralPath $directory -Force) {
        $relative=$prefix+$entry.Name
        if ($entry.Attributes -band [IO.FileAttributes]::ReparsePoint) { "link:${relative}" }
        elseif ($entry.PSIsContainer) {
            "dir:${relative}"
            ArchiveEntries $entry.FullName ($relative+'/')
        } else { "file:${relative}:$($entry.Length)" }
    }
}
function ProfileSnapshot([string]$dataRoot,[string]$archive) {
    $files=@{}
    foreach ($name in @('annotation-settings.json','config.json')) {
        $path=Join-Path $dataRoot $name
        if (Test-Path -LiteralPath $path -PathType Leaf) { $files[$name]=Hash $path }
    }
    $loggedIn=$false
    if ($files.ContainsKey('annotation-settings.json')) {
        $settings=Get-Content -LiteralPath (Join-Path $dataRoot 'annotation-settings.json') -Raw -Encoding UTF8 | ConvertFrom-Json
        $loggedIn=[bool]$settings.encryptedSession
    }
    $exists=Test-Path -LiteralPath $archive -PathType Container
    $entries=if ($exists) { ArchiveEntries $archive | Sort-Object -CaseSensitive } else { @() }
    @{files=$files;loggedIn=$loggedIn;archiveExists=$exists;entries=(ConvertTo-Json -Compress -InputObject @($entries))}
}
function AssertNoLinks([string]$p,[string]$root) {
    $current=Full $p
    while((Within $current $root)-or $current -eq (Full $root)) {
        if(Test-Path -LiteralPath $current) { if((Get-Item -LiteralPath $current -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Linked update path refused' } }
        if($current -eq (Full $root)){break};$current=[IO.Path]::GetDirectoryName($current)
    }
}
function SafeRelative([string]$name) {
    if(!$name -or $name.Length -gt 220 -or $name -match '[^a-zA-Z0-9_./-]' -or $name -match '(^/|//|(^|/)\.{1,2}(/|$)|[. ](/|$))') { throw 'Unsafe package path' }
    foreach($part in $name.Split('/')) { if($part -match '^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(\.|$)'){throw 'Reserved package path'} }
    if($name -match '^(AnnotationCapture-data|Archive|Updates)(/|$)' -or $name -match '(^|/)(config.json|annotation-settings.json|annotation-profile-[a-f0-9]+\.json|preferences.json|\.env[^/]*)$'){throw 'User data in package'}
}
function Manifest([string]$file) {
    $m=Get-Content -LiteralPath $file -Raw -Encoding UTF8|ConvertFrom-Json
    if($m.version -notmatch '^\d+\.\d+\.\d+$' -or $m.files.Count -lt 3 -or $m.files.Count -gt 2000){throw 'Invalid program manifest'}
    $seen=@{};$total=[long]0
    foreach($entry in $m.files){
        SafeRelative $entry.path
        if($entry.path -eq 'program-manifest.json' -or $seen.ContainsKey($entry.path.ToLowerInvariant()) -or $entry.sha256 -notmatch '^[a-f0-9]{64}$' -or $entry.size -lt 0){throw 'Invalid manifest file'}
        $seen[$entry.path.ToLowerInvariant()]=$true;$total+=[long]$entry.size
    }
    if($total -gt 2GB -or !$seen.ContainsKey('annotationcapture.exe') -or !$seen.ContainsKey('resources/app.asar')){throw 'Incomplete program manifest'}
    return $m
}
function ValidateFiles($m,[string]$root) {
    foreach($e in $m.files){$p=Join-Path $root $e.path;AssertNoLinks $p $root;if(!(Test-Path -LiteralPath $p -PathType Leaf) -or (Get-Item -LiteralPath $p).Length -ne $e.size -or (Hash $p) -ne $e.sha256){throw ('Program verification failed: '+$e.path)}}
}
function WaitForApplicationExit([string]$exe) {
    $deadline=[DateTime]::UtcNow.AddSeconds(30)
    do {
        $running=@(Get-Process -Name AnnotationCapture -ErrorAction SilentlyContinue | Where-Object { $_.Path -and (Full $_.Path) -eq (Full $exe) })
        if(!$running.Count){return}
        if([DateTime]::UtcNow -gt $deadline){throw 'Application processes still running'}
        Start-Sleep -Milliseconds 200
    } while($true)
}
function CopyProgramFile([string]$source,[string]$target) {
    $deadline=[DateTime]::UtcNow.AddSeconds(30)
    do {
        try {
            Copy-Item -LiteralPath $source -Destination $target -Force
            return
        } catch {
            $cause=$_.Exception
            while ($cause.InnerException) { $cause=$cause.InnerException }
            if ($cause -isnot [IO.IOException] -or ($cause.HResult -band 0xffff) -notin 32,33 -or
                [DateTime]::UtcNow -ge $deadline) { throw }
            # Browser native-messaging hosts may still be disconnecting or reconnecting.
            Start-Sleep -Milliseconds 200
        }
    } while($true)
}
if ($Mode -eq 'ResolveProfile') {
    $resolved=ResolveInstalledProfile (Full $ApplicationRoot)
    if ($null -eq $resolved) {
        [Console]::WriteLine('null')
    } else {
        [Console]::WriteLine((ConvertTo-Json -Compress -InputObject $resolved))
    }
    exit 0
}
$request=Get-Content -LiteralPath $RequestPath -Raw -Encoding UTF8|ConvertFrom-Json
$transaction=Full $request.transaction;$appRoot=Full $request.appRoot;$dataRoot=Full $request.dataRoot
$updates=Join-Path $dataRoot 'Updates';$payload=Join-Path $transaction 'payload';$rollback=Join-Path $transaction 'rollback'
$receipt=Join-Path $transaction 'receipt.json';$exe=Join-Path $appRoot 'AnnotationCapture.exe'
if(!(Within $transaction $updates) -or (Full $RequestPath) -ne (Join-Path $transaction 'request.json') -or $appRoot -eq [IO.Path]::GetPathRoot($appRoot).TrimEnd('\')){throw 'Invalid update root'}
foreach($p in @($appRoot,$transaction)){AssertNoLinks $p $p}
if($request.version -notmatch '^\d+\.\d+\.\d+$' -or $request.sha256 -notmatch '^[a-f0-9]{64}$' -or (Full $request.zip) -ne (Join-Path $transaction 'update.zip')){throw 'Invalid update request'}
VerifyProfile $request $appRoot $dataRoot
if(!(Test-Path -LiteralPath $request.zip) -or (Hash $request.zip) -ne $request.sha256){throw 'ZIP hash mismatch'}
if($Mode -eq 'Prepare') {
    if(Test-Path -LiteralPath $payload){throw 'Payload already exists'}
    $zip=[IO.Compression.ZipFile]::OpenRead($request.zip)
    try {
        if($zip.Entries.Count -gt 3000){throw 'Too many ZIP entries'}
        $manifestEntry=$zip.GetEntry('program-manifest.json');if(!$manifestEntry -or $manifestEntry.Length -gt 1MB){throw 'No program manifest'}
        [IO.Directory]::CreateDirectory($payload)|Out-Null
        [IO.Compression.ZipFileExtensions]::ExtractToFile($manifestEntry,(Join-Path $payload 'program-manifest.json'))
        $manifest=Manifest (Join-Path $payload 'program-manifest.json')
        if($manifest.version -ne $request.version){throw 'Version mismatch'}
        $expected=@{};foreach($e in $manifest.files){$expected[$e.path]=$e};$seen=@{}
        foreach($e in $zip.Entries){
            if($e.FullName.EndsWith('/')){continue}
            SafeRelative $e.FullName
            if($seen.ContainsKey($e.FullName.ToLowerInvariant())){throw 'Duplicate ZIP entry'};$seen[$e.FullName.ToLowerInvariant()]=$true
            if($e.FullName -eq 'program-manifest.json'){continue}
            if(!$expected.ContainsKey($e.FullName) -or $e.Length -ne $expected[$e.FullName].size){throw 'Unexpected ZIP entry'}
            $target=Join-Path $payload $e.FullName;if(!(Within $target $payload)){throw 'ZIP path escaped'}
            [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($target))|Out-Null
            [IO.Compression.ZipFileExtensions]::ExtractToFile($e,$target)
        }
        if($seen.Count -ne $manifest.files.Count+1){throw 'ZIP entries incomplete'}
        ValidateFiles $manifest $payload
        JsonWrite (Join-Path $transaction 'prepared.json') @{version=$manifest.version;files=$manifest.files.Count}
    } finally {$zip.Dispose()}
    exit 0
}
$new=Manifest (Join-Path $payload 'program-manifest.json');ValidateFiles $new $payload
$old=Manifest (Join-Path $appRoot 'program-manifest.json')
if($old.version -ne $request.currentVersion -or $new.version -ne $request.version -or [version]$new.version -le [version]$old.version){throw 'Update version mismatch'}
ValidateFiles $old $appRoot
$oldFiles=@{};foreach($e in $old.files){$oldFiles[$e.path]=$e}
foreach($e in $new.files){
    $target=Join-Path $appRoot $e.path;AssertNoLinks $target $appRoot
    if((Within $target $dataRoot) -or (Within $target $request.archiveRoot)){throw 'Program overlaps user data'}
    if((Test-Path -LiteralPath $target) -and !$oldFiles.ContainsKey($e.path)){throw 'Update would overwrite an unmanaged file'}
}
if ($request.offline -eq $true -and $request.parentPid -eq 0) {
    $parent=$null
    $running=Get-Process -Name AnnotationCapture -ErrorAction SilentlyContinue | Where-Object { $_.Path -and (Full $_.Path) -eq (Full $exe) }
    if ($running) { throw 'Exit the original application normally before applying an offline upgrade' }
} else {
    $parent=Get-Process -Id $request.parentPid -ErrorAction SilentlyContinue
}
if($parent -and (Full $parent.Path) -ne (Full $exe)){throw 'Parent process changed'}
$request | Add-Member -NotePropertyName profileGuard -NotePropertyValue 1 -Force
JsonWrite $RequestPath $request
JsonWrite (Join-Path $transaction 'worker-ready.json') @{pid=$PID}
if($parent -and !$parent.WaitForExit(30000)){throw 'Application did not exit; no files changed'}
WaitForApplicationExit $exe
$continuity=ProfileSnapshot $dataRoot $request.archiveRoot
Remove-Item -LiteralPath (Join-Path $transaction 'healthy.json') -Force -ErrorAction SilentlyContinue
$changes=@();$newProcess=$null
try {
    [IO.Directory]::CreateDirectory($rollback)|Out-Null
    foreach($e in @($new.files)+@(@{path='program-manifest.json';sha256=(Hash (Join-Path $payload 'program-manifest.json'))})){
        $target=Join-Path $appRoot $e.path;$source=Join-Path $payload $e.path
        if((Test-Path -LiteralPath $target) -and (Hash $target) -eq $e.sha256){continue}
        $backup=Join-Path $rollback $e.path;$existed=Test-Path -LiteralPath $target
        if($existed){[IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($backup))|Out-Null;Copy-Item -LiteralPath $target -Destination $backup}
        $changes+=@{path=$e.path;existed=$existed}
        [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($target))|Out-Null
        CopyProgramFile $source $target
    }
    ValidateFiles $new $appRoot
    $launchArgs=@('--userData',('"'+$dataRoot+'"'),'--archiveRoot',('"'+$request.archiveRoot+'"'),'--updateReceipt',('"'+$RequestPath+'"'))
    if($request.testMode){$launchArgs+='--testMode'}
    $newProcess=Start-Process -FilePath $exe -ArgumentList $launchArgs -WorkingDirectory $appRoot -WindowStyle Hidden -PassThru
    $healthy=Join-Path $transaction 'healthy.json';$deadline=[DateTime]::UtcNow.AddSeconds(45)
    while(!(Test-Path -LiteralPath $healthy)){
        Start-Sleep -Milliseconds 200
        if($newProcess.HasExited -or [DateTime]::UtcNow -gt $deadline){throw 'New application startup did not pass health check'}
    }
    $health=Get-Content -LiteralPath $healthy -Raw -Encoding UTF8|ConvertFrom-Json
    if($health.version -ne $new.version -or $health.pid -ne $newProcess.Id){throw 'Health acknowledgement mismatch'}
    if (!$health.dataRoot -or !$health.archiveRoot -or (Full $health.dataRoot) -ne $dataRoot -or
        (Full $health.archiveRoot) -ne (Full $request.archiveRoot)) { throw 'Startup used a different data or archive directory' }
    if ($continuity.loggedIn -and $health.loggedIn -ne $true) { throw 'Existing login could not be restored' }
    $confirmed=ProfileSnapshot $dataRoot $request.archiveRoot
    foreach ($name in $continuity.files.Keys) {
        if ($continuity.files[$name] -ne $confirmed.files[$name]) { throw 'Existing settings changed during startup' }
    }
    if ($continuity.archiveExists -ne $confirmed.archiveExists -or $continuity.entries -cne $confirmed.entries) { throw 'Existing archives changed during startup' }
    JsonWrite $receipt @{status='installed';version=$new.version;previousVersion=$old.version;changed=$changes.Count;rollback=$rollback;retainUntil=[DateTime]::UtcNow.AddDays(14).ToString('o');profileVerified=$true;loginPreserved=$continuity.loggedIn}
    # Only generated files in this verified transaction are removed; rollback remains.
    try { if((Within $payload $transaction) -and (Within $transaction $updates)){AssertNoLinks $payload $transaction;Remove-Item -LiteralPath $payload -Recurse -Force;Remove-Item -LiteralPath $request.zip -Force} } catch { }
} catch {
    $failure=$_.Exception.Message
    try {
        if($newProcess -and !$newProcess.HasExited){
            Stop-Process -Id $newProcess.Id -Force -ErrorAction SilentlyContinue
            if(!$newProcess.WaitForExit(15000)){throw 'New application did not terminate'}
        }
        WaitForApplicationExit $exe
        foreach($e in $changes) {
            $target=Join-Path $appRoot $e.path
            $backup=Join-Path $rollback $e.path
            AssertNoLinks $target $appRoot
            if($e.existed) {
                if((Test-Path -LiteralPath $target) -and (Hash $target) -eq (Hash $backup)) { continue }
                CopyProgramFile $backup $target
            } elseif(Test-Path -LiteralPath $target) {
                Remove-Item -LiteralPath $target -Force
            }
        }
        ValidateFiles $old $appRoot
    } catch {
        JsonWrite $receipt @{status='rollback-failed';version=$old.version;failedVersion=$new.version;error=$failure;rollbackError=$_.Exception.Message;rollback=$rollback}
        exit 1
    }
    JsonWrite $receipt @{status='rolled-back';version=$old.version;failedVersion=$new.version;error=$failure}
    Start-Process -FilePath $exe -ArgumentList @('--userData',('"'+$dataRoot+'"'),'--archiveRoot',('"'+$request.archiveRoot+'"'),'--background') -WorkingDirectory $appRoot -WindowStyle Hidden
    exit 1
}
