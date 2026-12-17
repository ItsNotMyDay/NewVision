$ErrorActionPreference = 'Stop'

$projectRoot = Split-Path -Parent $PSScriptRoot
$binaryDir = Join-Path $projectRoot 'src-tauri\binaries'
$targetBinary = Join-Path $binaryDir 'go2rtc-x86_64-pc-windows-msvc.exe'
$tempZip = Join-Path $env:TEMP 'newvision-go2rtc-win64.zip'
$tempDir = Join-Path $env:TEMP 'newvision-go2rtc-extract'
$headers = @{
    Accept = 'application/vnd.github+json'
    'X-GitHub-Api-Version' = '2022-11-28'
    'User-Agent' = 'NewVision-build'
}

New-Item -ItemType Directory -Force -Path $binaryDir | Out-Null
if (Test-Path $tempDir) { Remove-Item -Recurse -Force $tempDir }

Write-Host 'Resolving the latest official go2rtc Windows x64 release...'
$release = Invoke-RestMethod -Uri 'https://api.github.com/repos/AlexxIT/go2rtc/releases/latest' -Headers $headers
$asset = $release.assets | Where-Object { $_.name -eq 'go2rtc_win64.zip' } | Select-Object -First 1
if (-not $asset) {
    throw "Release $($release.tag_name) does not contain go2rtc_win64.zip."
}

Write-Host "Downloading go2rtc $($release.tag_name)..."
Invoke-WebRequest -Uri $asset.browser_download_url -Headers $headers -OutFile $tempZip
if ($asset.digest -and $asset.digest.StartsWith('sha256:')) {
    $expected = $asset.digest.Substring(7).ToLowerInvariant()
    $actual = (Get-FileHash -Path $tempZip -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($expected -ne $actual) {
        throw "go2rtc ZIP SHA-256 mismatch. Expected $expected, got $actual."
    }
}

New-Item -ItemType Directory -Force -Path $tempDir | Out-Null
Expand-Archive -Path $tempZip -DestinationPath $tempDir -Force
$files = Get-ChildItem -Path $tempDir -Recurse -File
Write-Host 'Files found in go2rtc_win64.zip:'
$files | ForEach-Object { Write-Host " - $($_.FullName)" }
$binary = $files | Where-Object {
    $_.Extension -ieq '.exe' -or $_.Name -ieq 'go2rtc'
} | Select-Object -First 1
if (-not $binary) {
    $archiveFiles = Get-ChildItem -Path $tempDir -Recurse -File | Select-Object -ExpandProperty FullName
    Write-Host 'Files found in go2rtc_win64.zip:'
    $archiveFiles | ForEach-Object { Write-Host " - $_" }
    throw 'No Windows executable was found inside go2rtc_win64.zip.'
}

Copy-Item -Path $binary.FullName -Destination $targetBinary -Force
if ((Get-Item $targetBinary).Length -lt 1MB) {
    throw 'Downloaded go2rtc executable is unexpectedly small.'
}
Write-Host "Installed Tauri sidecar: $targetBinary"
Get-FileHash -Path $targetBinary -Algorithm SHA256
Write-Host 'The executable is ignored by Git and bundled automatically by Tauri.'
