$ErrorActionPreference = 'Stop'

$target = [IO.Path]::GetFullPath($env:W_ASSISTANT_UPDATE_TARGET)
$staged = [IO.Path]::GetFullPath($env:W_ASSISTANT_UPDATE_FILE)
$targetDirectory = [IO.Path]::GetDirectoryName($target)
$stageDirectory = [IO.Path]::GetDirectoryName($staged)
$backup = [IO.Path]::Combine($stageDirectory, 'previous.exe')
$ready = [IO.Path]::Combine($stageDirectory, 'ready')
$install = [IO.Path]::Combine($stageDirectory, 'install')
$sha256 = $env:W_ASSISTANT_UPDATE_SHA256

if ([IO.Path]::GetExtension($target) -ne '.exe' -or
    [IO.Path]::GetDirectoryName($stageDirectory) -ne $targetDirectory -or
    [IO.Path]::GetFileName($stageDirectory) -notmatch '^\.w-assistant-update-[a-z0-9]+$' -or
    [IO.Path]::GetFileName($staged) -ne 'update.exe' -or
    $sha256 -notmatch '^[a-f0-9]{64}$' -or
    [IO.File]::Exists($backup)) {
    throw 'Invalid portable update paths or checksum.'
}

function Start-Portable([bool] $rollback) {
    foreach ($name in 'W_ASSISTANT_UPDATE_TARGET', 'W_ASSISTANT_UPDATE_FILE',
                      'W_ASSISTANT_UPDATE_SHA256', 'W_ASSISTANT_UPDATE_PID', 'W_ASSISTANT_SKIP_UPDATE_ONCE') {
        [Environment]::SetEnvironmentVariable($name, [NullString]::Value)
    }
    if ($rollback) { $env:W_ASSISTANT_SKIP_UPDATE_ONCE = '1' }
    $startInfo = [Diagnostics.ProcessStartInfo]::new($target)
    $startInfo.WorkingDirectory = $targetDirectory
    [Diagnostics.Process]::Start($startInfo)
}

$parentId = 0
if (-not [int]::TryParse($env:W_ASSISTANT_UPDATE_PID, [ref]$parentId) -or $parentId -le 0) {
    throw 'Invalid old app process ID.'
}
$cleanup = $false
$started = $false
$parentExited = $false
try {
    $cleanup = [IO.Directory]::Exists($stageDirectory) -and
        -not ([IO.File]::GetAttributes($stageDirectory) -band [IO.FileAttributes]::ReparsePoint)
    if (-not $cleanup -or -not [IO.File]::Exists($target) -or
        ([IO.File]::GetAttributes($staged) -band [IO.FileAttributes]::ReparsePoint) -or
        ([IO.File]::GetAttributes($target) -band [IO.FileAttributes]::ReparsePoint)) {
        throw 'Invalid portable update staging directory or file.'
    }
    $hasher = [Security.Cryptography.SHA256]::Create()
    try {
        $file = [IO.File]::OpenRead($staged)
        try { $actualHash = [BitConverter]::ToString($hasher.ComputeHash($file)).Replace('-', '') }
        finally { $file.Dispose() }
    } finally { $hasher.Dispose() }
    if ($actualHash -ne $sha256) {
        throw 'Portable update checksum did not match.'
    }
    $parent = try { [Diagnostics.Process]::GetProcessById($parentId) } catch [ArgumentException] {}
    [IO.File]::WriteAllText($ready, '')
    if ($parent -and -not $parent.WaitForExit(30000)) {
        throw 'Timed out waiting for the old app to exit.'
    }
    if (-not [IO.File]::Exists($install)) { return }
    $parentExited = $true

    # The portable launcher can still hold the EXE after Electron exits.
    $clock = [Diagnostics.Stopwatch]::StartNew()
    while ($true) {
        try {
            [IO.File]::Replace($staged, $target, $backup)
            break
        } catch [IO.IOException] {
            if ($clock.Elapsed.TotalSeconds -ge 30 -or [IO.File]::Exists($backup)) { throw }
            [Threading.Thread]::Sleep(500)
        }
    }
    $newApp = Start-Portable $false
    if ($newApp.WaitForExit(2000) -and $newApp.ExitCode -ne 0) {
        throw "Updated app exited with code $($newApp.ExitCode)."
    }
    $started = $true
} catch {
    if ([IO.File]::Exists($backup)) {
        if ([IO.File]::Exists($target)) {
            [IO.File]::Replace($backup, $target, [NullString]::Value)
        } else {
            [IO.File]::Move($backup, $target)
        }
    }
    if ($parentExited) { $null = Start-Portable $true }
    throw
} finally {
    if ($cleanup) {
        try {
            if ($started) { [IO.File]::Delete($backup) }
            [IO.File]::Delete($ready)
            [IO.File]::Delete($install)
            if (-not [IO.File]::Exists($backup)) {
                [IO.File]::Delete($staged)
                [IO.Directory]::Delete($stageDirectory)
            }
        } catch [IO.IOException] {
            Write-Warning $_.Exception.Message
        }
    }
}
