<#
.SYNOPSIS
    Stops the running Kiln desktop app and starts it again.

.DESCRIPTION
    Finds the installed Kiln.exe, stops only the processes that run from that
    install folder (the Electron main, renderer, GPU and crash-handler
    processes, and the extension server's node.exe that lives inside it),
    then starts Kiln again, detached from this window.

    Where it looks for Kiln, in this order:
      1. The -Path parameter, if given (an install folder or the exe itself).
         When -Path is given, nothing else is searched.
      2. Uninstall entries in the registry whose DisplayName is "Kiln"
         (or "Kiln <version>", which electron-builder writes by default):
           HKCU and HKLM, both the 64-bit and the WOW6432Node views.
         The folder comes from InstallLocation, or else from DisplayIcon
         (electron-builder writes DisplayIcon as "<install folder>\Kiln.exe,0").
      3. $env:ProgramFiles\Kiln\Kiln.exe   (installed "for all users")
      4. $env:LOCALAPPDATA\Programs\Kiln\Kiln.exe   (installed "only for me",
         the per-user default; the folder is named after productName "Kiln"
         because desktop/package.json sets nsis.oneClick to false)
    If more than one install is found, all are listed and the one whose exe
    was modified most recently is used.

    Stopping: each process first gets a polite close (CloseMainWindow, as if
    the window's X were clicked). Whatever is still running after
    -TimeoutSeconds (default 10) is ended with Stop-Process -Force. If Kiln
    asks whether to save changes when it closes, that question is not waited
    for beyond the timeout, so save your work first or raise -TimeoutSeconds.

    Only processes whose exe is inside a Kiln install folder are stopped.
    A development copy started with "npm run desktop" runs from the repo's
    node_modules\electron, not from an install folder, so it is always left
    alone.

.PARAMETER Path
    Kiln install folder, or the full path of Kiln.exe. Skips the search.

.PARAMETER All
    Also stop Kiln copies installed in other folders: for every running
    Kiln.exe, the processes whose exe is inside that Kiln.exe's folder.
    Processes are never matched by name or command line alone, so a dev copy
    (npm run desktop, which runs electron.exe) is still left alone; close its
    window yourself. This script's own PowerShell process and the processes
    that started it (such as npm) are never stopped.

.PARAMETER NoStart
    Only stop Kiln. Do not start it again.

.PARAMETER TimeoutSeconds
    Seconds to wait after the polite close before forcing (1 to 60, default 10).
    Kiln closes its local server and saves its settings when it quits, so
    give it time rather than forcing it.

.EXAMPLE
    .\restart-kiln.ps1
    Restarts the installed Kiln.

.EXAMPLE
    powershell -ExecutionPolicy Bypass -File .\restart-kiln.ps1
    Use this if PowerShell says "running scripts is disabled on this system".
    It allows this one run only and changes no setting.

.EXAMPLE
    .\restart-kiln.ps1 -Path "D:\Apps\Kiln"
    Restarts the Kiln installed in D:\Apps\Kiln.

.EXAMPLE
    .\restart-kiln.ps1 -NoStart
    Stops Kiln and leaves it stopped.

.EXAMPLE
    .\restart-kiln.ps1 -All
    Also stops Kiln copies running from other install folders, then starts
    the installed Kiln.

.EXAMPLE
    One line to paste into a PowerShell terminal (per-user install; it forces
    the stop, with no polite close first):

    $k="$env:LOCALAPPDATA\Programs\Kiln"; Get-Process | Where-Object { $_.Path -like "$k\*" } | Stop-Process -Force; Start-Sleep 2; Start-Process "$k\Kiln.exe"

.EXAMPLE
    From the repo's desktop folder, through the npm script in
    desktop/package.json:

    "restart:kiln": "powershell -NoProfile -ExecutionPolicy Bypass -File scripts/restart-kiln.ps1"

    Then run:  cd desktop; npm run restart:kiln
    Extra options go after "--", for example:  npm run restart:kiln -- -NoStart

.NOTES
    Works in Windows PowerShell 5.1 and PowerShell 7.
    Exit codes:
      0  done
      1  -Path does not point to a Kiln.exe
      2  no Kiln install found (nothing was stopped, unless -All was given)
      3  some Kiln processes could not be stopped (Kiln was not started again)
      4  Kiln could not be started
    If a stop fails with "Access is denied", Kiln may be running as another
    user or as administrator; run this script from an administrator window.
#>
[CmdletBinding()]
param(
    [string]$Path,
    [switch]$All,
    [switch]$NoStart,
    [ValidateRange(1, 60)]
    [int]$TimeoutSeconds = 10
)

Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Stop'

# Windows file names are case-insensitive, so this also matches kiln.exe.
$KilnExeName = 'Kiln.exe'
$KilnProcessName = 'Kiln'

function Exit-WithError {
    param([int]$Code, [string]$Message)
    [Console]::Error.WriteLine("restart-kiln: $Message")
    exit $Code
}

function Get-PropValue {
    # Reads a property that may be missing, without tripping StrictMode.
    param($Object, [string]$Name)
    if ($null -eq $Object) { return $null }
    $prop = $Object.PSObject.Properties[$Name]
    if ($null -eq $prop) { return $null }
    return $prop.Value
}

function ConvertTo-CleanPath {
    # Removes quotes, a trailing ",0" icon index and environment variables.
    param([string]$Value)
    if ([string]::IsNullOrWhiteSpace($Value)) { return $null }
    $v = $Value.Trim()
    if ($v -match '^"([^"]*)"') {
        $v = $Matches[1]
    } else {
        $v = ($v -split ',')[0]
    }
    $v = [Environment]::ExpandEnvironmentVariables($v.Trim())
    if ([string]::IsNullOrWhiteSpace($v)) { return $null }
    return $v
}

function Find-KilnExeInFolder {
    param([string]$Folder)
    if ([string]::IsNullOrWhiteSpace($Folder)) { return $null }
    $candidate = Join-Path $Folder $KilnExeName
    if (Test-Path -LiteralPath $candidate -PathType Leaf) {
        return (Get-Item -LiteralPath $candidate).FullName
    }
    return $null
}

function Get-KilnInstallsFromRegistry {
    $roots = @(
        'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall',
        'HKCU:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall',
        'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall',
        'HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall'
    )
    $results = @()
    foreach ($root in $roots) {
        if (-not (Test-Path -LiteralPath $root)) { continue }
        $keys = @(Get-ChildItem -LiteralPath $root -ErrorAction SilentlyContinue)
        foreach ($key in $keys) {
            $props = $null
            try {
                $props = Get-ItemProperty -LiteralPath $key.PSPath -ErrorAction Stop
            } catch {
                continue
            }
            $displayName = Get-PropValue $props 'DisplayName'
            if ([string]::IsNullOrWhiteSpace([string]$displayName)) { continue }
            # "Kiln", or "Kiln 1.2.3" as electron-builder writes by default.
            if ([string]$displayName -notmatch '^\s*Kiln(\s+v?\d[\w.+-]*)?\s*$') { continue }

            $exe = $null
            $location = ConvertTo-CleanPath ([string](Get-PropValue $props 'InstallLocation'))
            if ($location) { $exe = Find-KilnExeInFolder $location }
            if (-not $exe) {
                $icon = ConvertTo-CleanPath ([string](Get-PropValue $props 'DisplayIcon'))
                if ($icon) {
                    $iconFolder = $null
                    try { $iconFolder = Split-Path -Parent $icon } catch { $iconFolder = $null }
                    if ($iconFolder) { $exe = Find-KilnExeInFolder $iconFolder }
                }
            }
            if ($exe) {
                $results += New-Object PSObject -Property @{
                    Exe    = $exe
                    Source = "registry ($($key.Name))"
                }
            }
        }
    }
    return $results
}

function Get-ProcessInfoTable {
    # Win32_Process gives the exe path and command line when Get-Process
    # cannot read them, and the parent process id.
    $table = @{}
    try {
        foreach ($p in @(Get-CimInstance -ClassName Win32_Process -ErrorAction Stop)) {
            $table[[int]$p.ProcessId] = $p
        }
    } catch {
        Write-Verbose "Could not read Win32_Process: $($_.Exception.Message)"
    }
    return $table
}

function Get-ProtectedProcessIds {
    # This script's own process and its parents (for example npm and cmd),
    # so that -All never stops the thing that is running this script.
    param([hashtable]$InfoTable)
    $ids = @{}
    $current = $PID
    for ($i = 0; $i -lt 32; $i++) {
        if ($ids.ContainsKey($current)) { break }
        $ids[$current] = $true
        $info = $InfoTable[$current]
        if ($null -eq $info) { break }
        $parent = [int]$info.ParentProcessId
        if ($parent -le 0) { break }
        $current = $parent
    }
    return $ids
}

function Test-ProcessRunning {
    param([int]$Id)
    return ($null -ne (Get-Process -Id $Id -ErrorAction SilentlyContinue))
}

function Get-StillRunning {
    param([object[]]$Processes)
    return @($Processes | Where-Object { Test-ProcessRunning $_.Id })
}

# ---------------------------------------------------------------------------
# 1. Find the install
# ---------------------------------------------------------------------------

$kilnExe = $null

if ($PSBoundParameters.ContainsKey('Path')) {
    # Only trim spaces and quotes here: a folder name may contain commas.
    $given = [Environment]::ExpandEnvironmentVariables($Path.Trim().Trim('"'))
    if (-not $given) { Exit-WithError 1 "-Path is empty." }
    if (Test-Path -LiteralPath $given -PathType Container) {
        $kilnExe = Find-KilnExeInFolder $given
        if (-not $kilnExe) { Exit-WithError 1 "No $KilnExeName in '$given'." }
    } elseif (Test-Path -LiteralPath $given -PathType Leaf) {
        $item = Get-Item -LiteralPath $given
        if ($item.Name -ne $KilnExeName) {
            Exit-WithError 1 "'$given' is not $KilnExeName."
        }
        $kilnExe = $item.FullName
    } else {
        Exit-WithError 1 "'$given' does not exist."
    }
    Write-Host "Using Kiln from -Path: $kilnExe"
} else {
    $candidates = @()
    $candidates += @(Get-KilnInstallsFromRegistry)

    $programFolders = @()
    if ($env:ProgramFiles) { $programFolders += $env:ProgramFiles }
    # In 32-bit PowerShell, ProgramFiles is "Program Files (x86)"; also look
    # in the 64-bit folder.
    if ($env:ProgramW6432 -and ($programFolders -notcontains $env:ProgramW6432)) {
        $programFolders += $env:ProgramW6432
    }
    foreach ($pf in $programFolders) {
        $exe = Find-KilnExeInFolder (Join-Path $pf 'Kiln')
        if ($exe) {
            $candidates += New-Object PSObject -Property @{ Exe = $exe; Source = 'Program Files' }
        }
    }
    if ($env:LOCALAPPDATA) {
        $exe = Find-KilnExeInFolder (Join-Path $env:LOCALAPPDATA 'Programs\Kiln')
        if ($exe) {
            $candidates += New-Object PSObject -Property @{ Exe = $exe; Source = 'per-user (LOCALAPPDATA\Programs\Kiln)' }
        }
    }

    # Remove duplicates (paths compared case-insensitively).
    $seen = @{}
    $unique = @()
    foreach ($c in $candidates) {
        $keyPath = $c.Exe.ToLowerInvariant()
        if ($seen.ContainsKey($keyPath)) { continue }
        $seen[$keyPath] = $true
        $c | Add-Member -NotePropertyName Modified -NotePropertyValue (Get-Item -LiteralPath $c.Exe).LastWriteTime
        $unique += $c
    }

    if ($unique.Count -gt 1) {
        Write-Host "Found $($unique.Count) Kiln installs:"
        foreach ($c in $unique) {
            Write-Host ("  {0}  (modified {1:yyyy-MM-dd HH:mm}, from {2})" -f $c.Exe, $c.Modified, $c.Source)
        }
        $chosen = $unique | Sort-Object -Property Modified -Descending | Select-Object -First 1
        $kilnExe = $chosen.Exe
        Write-Host "Using the most recently modified one: $kilnExe"
        Write-Host "(Use -Path to pick another.)"
    } elseif ($unique.Count -eq 1) {
        $kilnExe = $unique[0].Exe
        Write-Host "Found Kiln: $kilnExe"
    } else {
        if (-not $All) {
            Exit-WithError 2 "No Kiln install found. Pass the folder with -Path, for example: .\restart-kiln.ps1 -Path 'C:\Path\To\Kiln'"
        }
        Write-Warning "No Kiln install found; with -All, stopping Kiln processes anyway."
    }
}

$installFolder = $null
if ($kilnExe) {
    $installFolder = (Split-Path -Parent $kilnExe).TrimEnd('\') + '\'
}

# ---------------------------------------------------------------------------
# 2. Find the processes to stop
# ---------------------------------------------------------------------------
# Only processes whose exe lies inside a Kiln install folder are stopped: the
# chosen install, and with -All also the folder of every other running
# Kiln.exe. Nothing is matched by name or command line alone.

$infoTable = Get-ProcessInfoTable
$protectedIds = Get-ProtectedProcessIds $infoTable

$processes = @()
foreach ($proc in @(Get-Process)) {
    if ($protectedIds.ContainsKey($proc.Id)) { continue }
    $procPath = $null
    try { $procPath = $proc.Path } catch { $procPath = $null }
    $info = $infoTable[$proc.Id]
    if ((-not $procPath) -and ($null -ne $info)) { $procPath = $info.ExecutablePath }
    $processes += New-Object PSObject -Property @{
        Process = $proc
        Path    = [string]$procPath
        IsKiln  = ($proc.ProcessName -eq $KilnProcessName)  # -eq ignores case
    }
}

$folders = @()
if ($installFolder) { $folders += $installFolder }
if ($All) {
    foreach ($p in $processes) {
        if ($p.IsKiln -and $p.Path -and ((Split-Path -Leaf $p.Path) -eq $KilnExeName)) {
            $folder = (Split-Path -Parent $p.Path).TrimEnd('\') + '\'
            if ($folders -notcontains $folder) { $folders += $folder }  # -notcontains ignores case
        }
    }
}

$targets = @()
$unreadable = @()
$elsewhere = @()

foreach ($p in $processes) {
    $inFolder = $false
    if ($p.Path) {
        foreach ($folder in $folders) {
            if ($p.Path.StartsWith($folder, [StringComparison]::OrdinalIgnoreCase)) { $inFolder = $true; break }
        }
    }
    if ($inFolder) {
        $targets += $p.Process
    } elseif ($p.IsKiln) {
        if ($p.Path) {
            $elsewhere += New-Object PSObject -Property @{ Id = $p.Process.Id; Path = $p.Path }
        } else {
            $unreadable += $p.Process
        }
    }
}

foreach ($p in $elsewhere) {
    Write-Warning ("Not stopping Kiln process {0} from another folder: {1} (use -All, or -Path for that copy)." -f $p.Id, $p.Path)
}
foreach ($p in $unreadable) {
    Write-Warning ("Not stopping Kiln process {0}: its path could not be read (it may belong to another user or run as administrator). Run this script from an administrator window to stop it." -f $p.Id)
}

# ---------------------------------------------------------------------------
# 3. Stop them: polite close first, then force
# ---------------------------------------------------------------------------

if ($targets.Count -eq 0) {
    Write-Host "Kiln is not running."
} else {
    Write-Host "Stopping $($targets.Count) Kiln process(es)..."

    foreach ($p in $targets) {
        try {
            if ($p.MainWindowHandle -ne [IntPtr]::Zero) {
                [void]$p.CloseMainWindow()
            }
        } catch {
            Write-Verbose "Could not close the window of process $($p.Id): $($_.Exception.Message)"
        }
    }

    $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
    $alive = @(Get-StillRunning $targets)
    while ($alive.Count -gt 0 -and (Get-Date) -lt $deadline) {
        Start-Sleep -Milliseconds 250
        $alive = @(Get-StillRunning $targets)
    }

    if ($alive.Count -gt 0) {
        Write-Host "Forcing $($alive.Count) process(es) that did not close..."
        foreach ($p in $alive) {
            try {
                Stop-Process -Id $p.Id -Force -ErrorAction Stop
            } catch {
                if (Test-ProcessRunning $p.Id) {
                    Write-Warning ("Could not stop process {0} ({1}): {2}" -f $p.Id, $p.ProcessName, $_.Exception.Message)
                }
            }
        }
        # Give Windows a moment to finish ending them.
        $deadline = (Get-Date).AddSeconds(3)
        $alive = @(Get-StillRunning $alive)
        while ($alive.Count -gt 0 -and (Get-Date) -lt $deadline) {
            Start-Sleep -Milliseconds 250
            $alive = @(Get-StillRunning $alive)
        }
    }

    if ($alive.Count -gt 0) {
        $ids = ($alive | ForEach-Object { $_.Id }) -join ', '
        Exit-WithError 3 "These Kiln processes are still running: $ids. Kiln was not started again. Try an administrator window, or end them in Task Manager."
    }
    Write-Host "Kiln stopped."
}

# ---------------------------------------------------------------------------
# 4. Start it again
# ---------------------------------------------------------------------------

if ($NoStart) {
    exit 0
}

if (-not $kilnExe) {
    Exit-WithError 2 "Stopped what was running, but no Kiln install was found to start. Use -Path."
}

# A short pause so Electron's single-instance lock is released.
Start-Sleep -Milliseconds 500

try {
    $started = Start-Process -FilePath $kilnExe -WorkingDirectory (Split-Path -Parent $kilnExe) -PassThru -ErrorAction Stop
    Write-Host "Started Kiln (process $($started.Id))."
} catch {
    Exit-WithError 4 "Could not start '$kilnExe': $($_.Exception.Message)"
}

exit 0
