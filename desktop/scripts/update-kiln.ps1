<#
.SYNOPSIS
    Updates the installed Kiln desktop app to the latest GitHub release.

.DESCRIPTION
    1. Finds the installed Kiln.exe and its version (the "Kiln" uninstall entry
       in the registry, else Program Files\Kiln or LOCALAPPDATA\Programs\Kiln),
       the same places restart-kiln.ps1 looks.
    2. Asks the GitHub API for the latest release of the repo (drafts and
       pre-releases are never "latest"), downloads its latest.yml and reads the
       version, the installer's file name, its sha512 and its size.
    3. If that version is newer (or with -Force), downloads the installer to
       %TEMP%\kiln-update, checks its size and sha512, and refuses it if either
       differs.
    4. Stops Kiln with restart-kiln.ps1 -NoStart, runs the installer silently
       (/S --updated), waits for it, and starts Kiln again.

    Downloads go only to https://api.github.com, https://github.com,
    https://objects.githubusercontent.com and
    https://release-assets.githubusercontent.com; a redirect anywhere else is
    refused. No login is sent.

    If Kiln is installed for all users (C:\Program Files\Kiln), the installer
    asks Windows for administrator rights (a UAC prompt). The installer is not
    signed, so Windows may also warn about it.

.PARAMETER Check
    Only report the installed and the latest version. Changes nothing.

.PARAMETER Force
    Install the latest release even if it is not newer than the installed one.

.PARAMETER Path
    Kiln install folder, or the full path of Kiln.exe. Skips the search.

.PARAMETER Repo
    owner/name of the GitHub repo. Default: build.publish in desktop\package.json,
    else saileshrajaram1-cmyk/Kiln-1.

.EXAMPLE
    cd desktop; npm run update:kiln

.EXAMPLE
    npm run update:kiln -- -Check

.EXAMPLE
    powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\update-kiln.ps1 -Force

.NOTES
    Works in Windows PowerShell 5.1 and PowerShell 7 (not yet run on either).
    Exit codes:
      0  done, or already up to date (also for -Check)
      1  -Path does not point to a Kiln.exe
      2  no Kiln install found
      3  Kiln could not be stopped (nothing was installed)
      4  Kiln could not be started after the update
      5  the latest release could not be read (network, no release, no latest.yml)
      6  the download failed or did not match latest.yml (nothing was run)
      7  the installer failed
#>
[CmdletBinding()]
param(
    [switch]$Check,
    [switch]$Force,
    [string]$Path,
    [string]$Repo
)

Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Stop'

$KilnExeName = 'Kiln.exe'
$DefaultRepo = 'saileshrajaram1-cmyk/Kiln-1'
$ApiHosts = @('api.github.com')
$DownloadHosts = @('github.com', 'objects.githubusercontent.com', 'release-assets.githubusercontent.com')
$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$RestartScript = Join-Path $ScriptDir 'restart-kiln.ps1'

function Exit-WithError {
    param([int]$Code, [string]$Message)
    [Console]::Error.WriteLine("update-kiln: $Message")
    exit $Code
}

function Get-PropValue {
    param($Object, [string]$Name)
    if ($null -eq $Object) { return $null }
    $prop = $Object.PSObject.Properties[$Name]
    if ($null -eq $prop) { return $null }
    return $prop.Value
}

function ConvertTo-CleanPath {
    param([string]$Value)
    if ([string]::IsNullOrWhiteSpace($Value)) { return $null }
    $v = $Value.Trim()
    if ($v -match '^"([^"]*)"') { $v = $Matches[1] } else { $v = ($v -split ',')[0] }
    $v = [Environment]::ExpandEnvironmentVariables($v.Trim())
    if ([string]::IsNullOrWhiteSpace($v)) { return $null }
    return $v
}

function Find-KilnExeInFolder {
    param([string]$Folder)
    if ([string]::IsNullOrWhiteSpace($Folder)) { return $null }
    $candidate = Join-Path $Folder $KilnExeName
    if (Test-Path -LiteralPath $candidate -PathType Leaf) { return (Get-Item -LiteralPath $candidate).FullName }
    return $null
}

# ---------------------------------------------------------------------------
# Versions
# ---------------------------------------------------------------------------

function ConvertTo-KilnVersion {
    # '1.2.3-beta.1' -> object with Major, Minor, Patch, Pre (string, '' for a release). $null if not a version.
    param([string]$Text)
    if ([string]::IsNullOrWhiteSpace($Text)) { return $null }
    if ($Text.Trim() -notmatch '^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$') { return $null }
    $pre = ''
    if ($Matches.ContainsKey(4) -and $Matches[4]) { $pre = $Matches[4] }
    return New-Object PSObject -Property @{
        Major = [long]$Matches[1]; Minor = [long]$Matches[2]; Patch = [long]$Matches[3]; Pre = $pre
    }
}

function Compare-PreRelease {
    param([string]$A, [string]$B)
    if ($A -eq $B) { return 0 }
    if (-not $A) { return 1 }   # a release is newer than its pre-releases
    if (-not $B) { return -1 }
    $x = $A.Split('.'); $y = $B.Split('.')
    $n = [Math]::Max($x.Length, $y.Length)
    for ($i = 0; $i -lt $n; $i++) {
        if ($i -ge $x.Length) { return -1 }
        if ($i -ge $y.Length) { return 1 }
        $xn = $x[$i] -match '^\d+$'; $yn = $y[$i] -match '^\d+$'
        if ($xn -and $yn) {
            $d = [long]$x[$i] - [long]$y[$i]
            if ($d -ne 0) { return [Math]::Sign($d) }
        } elseif ($xn -ne $yn) {
            if ($xn) { return -1 } else { return 1 }
        } else {
            $c = [string]::CompareOrdinal($x[$i], $y[$i])
            if ($c -ne 0) { return [Math]::Sign($c) }
        }
    }
    return 0
}

function Compare-KilnVersion {
    # -1, 0 or 1, like semver.
    param($A, $B)
    foreach ($k in 'Major', 'Minor', 'Patch') {
        if ($A.$k -ne $B.$k) { if ($A.$k -lt $B.$k) { return -1 } else { return 1 } }
    }
    return Compare-PreRelease $A.Pre $B.Pre
}

# ---------------------------------------------------------------------------
# Find the install and its version
# ---------------------------------------------------------------------------

function Get-KilnInstalls {
    $roots = @(
        'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall',
        'HKCU:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall',
        'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall',
        'HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall'
    )
    $results = @()
    foreach ($root in $roots) {
        if (-not (Test-Path -LiteralPath $root)) { continue }
        foreach ($key in @(Get-ChildItem -LiteralPath $root -ErrorAction SilentlyContinue)) {
            $props = $null
            try { $props = Get-ItemProperty -LiteralPath $key.PSPath -ErrorAction Stop } catch { continue }
            $displayName = [string](Get-PropValue $props 'DisplayName')
            if ($displayName -notmatch '^\s*Kiln(\s+v?\d[\w.+-]*)?\s*$') { continue }
            $exe = $null
            $location = ConvertTo-CleanPath ([string](Get-PropValue $props 'InstallLocation'))
            if ($location) { $exe = Find-KilnExeInFolder $location }
            if (-not $exe) {
                $icon = ConvertTo-CleanPath ([string](Get-PropValue $props 'DisplayIcon'))
                if ($icon) { $exe = Find-KilnExeInFolder (Split-Path -Parent $icon) }
            }
            if ($exe) {
                $results += New-Object PSObject -Property @{
                    Exe = $exe; Version = [string](Get-PropValue $props 'DisplayVersion'); Source = "registry ($($key.Name))"
                }
            }
        }
    }
    $folders = @()
    if ($env:ProgramFiles) { $folders += (Join-Path $env:ProgramFiles 'Kiln') }
    if ($env:ProgramW6432) { $folders += (Join-Path $env:ProgramW6432 'Kiln') }
    if ($env:LOCALAPPDATA) { $folders += (Join-Path $env:LOCALAPPDATA 'Programs\Kiln') }
    foreach ($f in $folders) {
        $exe = Find-KilnExeInFolder $f
        if ($exe) { $results += New-Object PSObject -Property @{ Exe = $exe; Version = ''; Source = $f } }
    }
    return $results
}

function Get-ExeVersion {
    # The version electron-builder writes into Kiln.exe (ProductVersion, e.g. "0.4.0").
    param([string]$Exe)
    try {
        $info = (Get-Item -LiteralPath $Exe).VersionInfo
        foreach ($v in @($info.ProductVersion, $info.FileVersion)) {
            if ($v) {
                $t = ([string]$v).Trim()
                if (ConvertTo-KilnVersion $t) { return $t }
                if ($t -match '^(\d+\.\d+\.\d+)(\.0)?$') { return $Matches[1] }
            }
        }
    } catch { }
    return ''
}

function Find-Kiln {
    if ($script:Path) {
        $given = [Environment]::ExpandEnvironmentVariables($script:Path.Trim().Trim('"'))
        $exe = $null
        if (Test-Path -LiteralPath $given -PathType Container) { $exe = Find-KilnExeInFolder $given }
        elseif ((Test-Path -LiteralPath $given -PathType Leaf) -and ((Split-Path -Leaf $given) -eq $KilnExeName)) { $exe = (Get-Item -LiteralPath $given).FullName }
        if (-not $exe) { Exit-WithError 1 "No $KilnExeName at '$given'." }
        $match = @(Get-KilnInstalls | Where-Object { $_.Exe -eq $exe -and $_.Version } | Select-Object -First 1)
        $version = ''
        if ($match.Count -gt 0) { $version = $match[0].Version }
        return New-Object PSObject -Property @{ Exe = $exe; Version = $version; Source = '-Path' }
    }
    $seen = @{}
    $unique = @()
    foreach ($c in @(Get-KilnInstalls)) {
        $k = $c.Exe.ToLowerInvariant()
        if ($seen.ContainsKey($k)) {
            if (-not $seen[$k].Version -and $c.Version) { $seen[$k].Version = $c.Version }
            continue
        }
        $c | Add-Member -NotePropertyName Modified -NotePropertyValue (Get-Item -LiteralPath $c.Exe).LastWriteTime
        $seen[$k] = $c
        $unique += $c
    }
    if ($unique.Count -eq 0) { Exit-WithError 2 "No Kiln install found. Pass the folder with -Path." }
    $chosen = $unique | Sort-Object -Property Modified -Descending | Select-Object -First 1
    if ($unique.Count -gt 1) {
        Write-Host "Found $($unique.Count) Kiln installs; using the most recently modified one (use -Path to pick another):"
        foreach ($c in $unique) { Write-Host ("  {0}  (version {1}, modified {2:yyyy-MM-dd HH:mm})" -f $c.Exe, $c.Version, $c.Modified) }
    }
    return $chosen
}

# ---------------------------------------------------------------------------
# HTTPS with an allow-list, redirects checked by hand
# ---------------------------------------------------------------------------

try { [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12 } catch { }
Add-Type -AssemblyName System.Net.Http
$handler = New-Object System.Net.Http.HttpClientHandler
$handler.AllowAutoRedirect = $false
$client = New-Object System.Net.Http.HttpClient($handler)
$client.Timeout = [TimeSpan]::FromMinutes(30)
[void]$client.DefaultRequestHeaders.UserAgent.ParseAdd('Kiln-Update-Script/1.0')

function Test-AllowedUri {
    param([Uri]$Uri, [string[]]$Hosts)
    return ($Uri.IsAbsoluteUri -and $Uri.Scheme -eq 'https' -and -not $Uri.UserInfo -and $Uri.Port -eq 443 -and ($Hosts -contains $Uri.Host.ToLowerInvariant()))
}

function Invoke-AllowedGet {
    # Returns the final HttpResponseMessage (headers read, body not yet). Follows up to 5 redirects, each checked.
    param([string]$Url, [string[]]$Hosts, [hashtable]$Headers = @{})
    $uri = New-Object Uri($Url)
    for ($hop = 0; $hop -le 5; $hop++) {
        if (-not (Test-AllowedUri $uri $Hosts)) { throw "Refusing to download from $($uri.Scheme)://$($uri.Authority)." }
        $req = New-Object System.Net.Http.HttpRequestMessage([System.Net.Http.HttpMethod]::Get, $uri)
        foreach ($k in $Headers.Keys) { [void]$req.Headers.TryAddWithoutValidation($k, [string]$Headers[$k]) }
        $resp = $client.SendAsync($req, [System.Net.Http.HttpCompletionOption]::ResponseHeadersRead).GetAwaiter().GetResult()
        $code = [int]$resp.StatusCode
        if (@(301, 302, 303, 307, 308) -notcontains $code) { return $resp }
        $loc = $resp.Headers.Location
        $resp.Dispose()
        if ($null -eq $loc) { throw "Redirect without an address from $($uri.Host)." }
        if ($loc.IsAbsoluteUri) { $uri = $loc } else { $uri = New-Object Uri($uri, $loc) }
    }
    throw 'Too many redirects.'
}

function Get-Text {
    param([string]$Url, [string[]]$Hosts, [hashtable]$Headers = @{})
    $resp = Invoke-AllowedGet $Url $Hosts $Headers
    try {
        $code = [int]$resp.StatusCode
        if ($code -ne 200) { throw (New-Object System.Net.WebException("HTTP $code from $((New-Object Uri($Url)).Host)")) }
        return $resp.Content.ReadAsStringAsync().GetAwaiter().GetResult()
    } finally { $resp.Dispose() }
}

function Get-Sha512Base64 {
    param([string]$File)
    $sha = [System.Security.Cryptography.SHA512]::Create()
    $fs = [System.IO.File]::OpenRead($File)
    try { return [Convert]::ToBase64String($sha.ComputeHash($fs)) } finally { $fs.Dispose(); $sha.Dispose() }
}

function Save-Verified {
    # Downloads to <Dest>.part, checks size and sha512, renames to Dest. Reuses a matching file at Dest.
    param([string]$Url, [string]$Dest, [string]$Sha512, [long]$Size)
    if ((Test-Path -LiteralPath $Dest -PathType Leaf) -and ((Get-Item -LiteralPath $Dest).Length -eq $Size) -and ((Get-Sha512Base64 $Dest) -ceq $Sha512)) {
        Write-Host "Using the installer already downloaded: $Dest"
        return
    }
    Remove-Item -LiteralPath $Dest -Force -ErrorAction SilentlyContinue
    $part = "$Dest.part"
    $resp = Invoke-AllowedGet $Url $DownloadHosts
    try {
        $code = [int]$resp.StatusCode
        if ($code -ne 200) { throw "The installer could not be downloaded (HTTP $code)." }
        $declared = $resp.Content.Headers.ContentLength
        if ($null -ne $declared -and $declared -ne $Size) { throw "The installer on GitHub is $declared bytes, but latest.yml says $Size." }
        $in = $resp.Content.ReadAsStreamAsync().GetAwaiter().GetResult()
        $out = [System.IO.File]::Create($part)
        try {
            $buffer = New-Object byte[] 262144
            $total = [long]0
            $lastPct = -1
            while (($n = $in.Read($buffer, 0, $buffer.Length)) -gt 0) {
                $total += $n
                if ($total -gt $Size) { throw "The installer is larger than latest.yml says ($Size bytes)." }
                $out.Write($buffer, 0, $n)
                $pct = [int](100 * $total / $Size)
                if ($pct -ne $lastPct) { Write-Progress -Activity 'Downloading Kiln' -Status "$pct%" -PercentComplete $pct; $lastPct = $pct }
            }
        } finally {
            $out.Dispose(); $in.Dispose()
            Write-Progress -Activity 'Downloading Kiln' -Completed
        }
        if ($total -ne $Size) { throw "The download is $total bytes, but latest.yml says $Size." }
        $actual = Get-Sha512Base64 $part
        if ($actual -cne $Sha512) { throw 'The installer does not match the sha512 in latest.yml. It was deleted and not run.' }
        Move-Item -LiteralPath $part -Destination $Dest -Force
    } catch {
        Remove-Item -LiteralPath $part -Force -ErrorAction SilentlyContinue
        throw
    } finally {
        $resp.Dispose()
    }
}

# ---------------------------------------------------------------------------
# latest.yml
# ---------------------------------------------------------------------------

function ConvertFrom-YmlValue {
    param([string]$Raw)
    $v = $Raw.Trim()
    if ($v.Length -ge 2 -and $v.StartsWith("'") -and $v.EndsWith("'")) { return $v.Substring(1, $v.Length - 2).Replace("''", "'") }
    if ($v.Length -ge 2 -and $v.StartsWith('"') -and $v.EndsWith('"')) { return $v.Substring(1, $v.Length - 2) }
    return $v
}

function ConvertFrom-LatestYml {
    # Same subset as parseLatestYml in desktop/updater.js. Returns Version, Name, Sha512, Size.
    param([string]$Text)
    $top = @{}
    $files = @()
    $inFiles = $false
    $current = $null
    foreach ($rawLine in ($Text -split "`r?`n")) {
        if (-not $rawLine.Trim() -or $rawLine.TrimStart().StartsWith('#')) { continue }
        $indent = $rawLine.Length - $rawLine.TrimStart().Length
        $line = $rawLine.Trim()
        if ($indent -eq 0) {
            $current = $null
            if ($line -notmatch '^([A-Za-z0-9_]+):(.*)$') { throw "latest.yml: cannot read the line '$line'." }
            $key = $Matches[1]; $rest = $Matches[2]
            $inFiles = ($key -eq 'files' -and -not $rest.Trim())
            if (-not $inFiles) { $top[$key] = ConvertFrom-YmlValue $rest }
            continue
        }
        if (-not $inFiles) { continue }
        $body = $line
        if ($body.StartsWith('- ')) { $current = @{}; $files += $current; $body = $body.Substring(2).Trim() }
        if ($null -eq $current) { throw 'latest.yml: a files entry does not start with "-".' }
        if ($body -match '^([A-Za-z0-9_]+):(.*)$') { $current[$Matches[1]] = ConvertFrom-YmlValue $Matches[2] }
    }
    if (-not $top.ContainsKey('version') -or -not (ConvertTo-KilnVersion $top['version'])) { throw 'latest.yml has no valid version.' }
    $entry = $null
    foreach ($f in $files) { if ($top.ContainsKey('path') -and $f['url'] -eq $top['path']) { $entry = $f; break } }
    if ($null -eq $entry) { foreach ($f in $files) { if ([string]$f['url'] -match '\.exe$') { $entry = $f; break } } }
    if ($null -eq $entry) { throw 'latest.yml names no Windows installer.' }
    $name = [string]$entry['url']
    if ($name -notmatch '^[A-Za-z0-9_-][A-Za-z0-9._-]*\.exe$') { throw "latest.yml names an unsafe installer file: '$name'." }
    $sha = [string]$entry['sha512']
    if ($sha -notmatch '^[A-Za-z0-9+/]{86}==$') { throw 'latest.yml has no valid sha512 for the installer.' }
    $size = [long]0
    if (-not [long]::TryParse([string]$entry['size'], [ref]$size) -or $size -le 0) { throw 'latest.yml has no valid size for the installer.' }
    return New-Object PSObject -Property @{ Version = $top['version']; Name = $name; Sha512 = $sha; Size = $size }
}

# ---------------------------------------------------------------------------
# 1. Installed version
# ---------------------------------------------------------------------------

$kiln = Find-Kiln
$installedText = $kiln.Version
if (-not (ConvertTo-KilnVersion $installedText)) { $installedText = Get-ExeVersion $kiln.Exe }
$installed = ConvertTo-KilnVersion $installedText
Write-Host "Installed: Kiln $(if ($installed) { $installedText } else { '(version unknown)' }) at $($kiln.Exe)"

# ---------------------------------------------------------------------------
# 2. Latest release
# ---------------------------------------------------------------------------

if (-not $Repo) {
    $Repo = $DefaultRepo
    try {
        $pkg = Get-Content -LiteralPath (Join-Path $ScriptDir '..\package.json') -Raw | ConvertFrom-Json
        $publish = Get-PropValue (Get-PropValue $pkg 'build') 'publish'
        foreach ($p in @($publish)) {
            if ((Get-PropValue $p 'provider') -eq 'github' -and (Get-PropValue $p 'owner') -and (Get-PropValue $p 'repo')) { $Repo = "$($p.owner)/$($p.repo)"; break }
        }
    } catch { Write-Verbose "Could not read package.json: $($_.Exception.Message)" }
}
if ($Repo -notmatch '^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$') { Exit-WithError 5 "-Repo must look like owner/name, not '$Repo'." }

try {
    $apiText = Get-Text "https://api.github.com/repos/$Repo/releases/latest" $ApiHosts @{ 'Accept' = 'application/vnd.github+json'; 'X-GitHub-Api-Version' = '2022-11-28' }
    $release = $apiText | ConvertFrom-Json
} catch {
    $msg = $_.Exception.Message
    if ($msg -match 'HTTP 404') { Exit-WithError 5 "No release is published on github.com/$Repo yet." }
    if ($msg -match 'HTTP 403|HTTP 429') { Exit-WithError 5 'GitHub is limiting requests right now. Try again in an hour.' }
    Exit-WithError 5 "Could not read the latest release of $Repo`: $msg"
}
if ($release.draft -or $release.prerelease) { Exit-WithError 5 'The latest release is a draft or a pre-release.' }
$ymlAsset = @($release.assets | Where-Object { $_.name -eq 'latest.yml' }) | Select-Object -First 1
if (-not $ymlAsset) { Exit-WithError 5 "The latest release ($($release.tag_name)) has no latest.yml. Upload desktop\dist\latest.yml with the installer." }
try {
    $info = ConvertFrom-LatestYml (Get-Text $ymlAsset.browser_download_url $DownloadHosts)
} catch {
    Exit-WithError 5 "latest.yml could not be read: $($_.Exception.Message)"
}
$exeAsset = @($release.assets | Where-Object { $_.name -eq $info.Name }) | Select-Object -First 1
if (-not $exeAsset) { Exit-WithError 5 "The latest release has no file named $($info.Name)." }
if ([long]$exeAsset.size -ne $info.Size) { Exit-WithError 5 "$($info.Name) on GitHub is $($exeAsset.size) bytes, but latest.yml says $($info.Size)." }
$latest = ConvertTo-KilnVersion $info.Version
Write-Host "Latest:    Kiln $($info.Version) ($($release.tag_name), $($release.html_url))"

$newer = $true
if ($installed) { $newer = (Compare-KilnVersion $latest $installed) -gt 0 }
if ($latest.Pre -and -not $Force) { $newer = $false }

if ($Check) {
    if ($newer) { Write-Host "An update is available. Run without -Check to install it." } else { Write-Host 'Kiln is up to date.' }
    exit 0
}
if (-not $newer -and -not $Force) {
    Write-Host 'Kiln is up to date. Use -Force to reinstall the latest release.'
    exit 0
}

# ---------------------------------------------------------------------------
# 3. Download and verify
# ---------------------------------------------------------------------------

$dir = Join-Path ([IO.Path]::GetTempPath()) 'kiln-update'
New-Item -ItemType Directory -Force -Path $dir | Out-Null
Get-ChildItem -LiteralPath $dir -ErrorAction SilentlyContinue | Where-Object { $_.Name -ne $info.Name } | Remove-Item -Force -Recurse -ErrorAction SilentlyContinue
$installer = Join-Path $dir $info.Name
try {
    Write-Host "Downloading $($info.Name) ($([Math]::Round($info.Size / 1MB, 1)) MB)..."
    Save-Verified $exeAsset.browser_download_url $installer $info.Sha512 $info.Size
} catch {
    Exit-WithError 6 $_.Exception.Message
}
Write-Host 'The installer matches the size and sha512 in latest.yml.'

# ---------------------------------------------------------------------------
# 4. Stop Kiln, install, start Kiln
# ---------------------------------------------------------------------------

if (-not (Test-Path -LiteralPath $RestartScript -PathType Leaf)) { Exit-WithError 3 "restart-kiln.ps1 is missing next to this script." }
& $RestartScript -Path $kiln.Exe -NoStart
if ($LASTEXITCODE -ne 0) { Exit-WithError 3 "Kiln could not be stopped (restart-kiln.ps1 exit code $LASTEXITCODE). Nothing was installed." }

Write-Host "Installing Kiln $($info.Version). Windows may ask for permission; the installer is not signed, so it may warn too..."
try {
    $proc = Start-Process -FilePath $installer -ArgumentList '/S', '--updated' -PassThru -Wait
} catch {
    Exit-WithError 7 "The installer could not be started: $($_.Exception.Message)"
}
if ($proc.ExitCode -ne 0) {
    Write-Warning "The installer ended with exit code $($proc.ExitCode). If you said no to the permission prompt, nothing changed."
}

$after = Get-ExeVersion $kiln.Exe
$reg = @(Get-KilnInstalls | Where-Object { $_.Exe -eq $kiln.Exe -and $_.Version } | Select-Object -First 1)
if ($reg.Count -gt 0) { $after = $reg[0].Version }
if ($after) { Write-Host "Installed version is now $after." }
if ($proc.ExitCode -ne 0 -and $after -ne $info.Version) {
    Write-Host 'Starting the Kiln that is still installed...'
}

if (-not (Test-Path -LiteralPath $kiln.Exe -PathType Leaf)) { Exit-WithError 4 "Kiln.exe is no longer at $($kiln.Exe). Start Kiln from the Start menu." }
Start-Sleep -Milliseconds 500
try {
    $started = Start-Process -FilePath $kiln.Exe -WorkingDirectory (Split-Path -Parent $kiln.Exe) -PassThru -ErrorAction Stop
    Write-Host "Started Kiln (process $($started.Id))."
} catch {
    Exit-WithError 4 "Could not start '$($kiln.Exe)': $($_.Exception.Message)"
}
if ($proc.ExitCode -ne 0 -and $after -ne $info.Version) { exit 7 }
exit 0
