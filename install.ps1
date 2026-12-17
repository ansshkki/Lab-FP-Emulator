# Lab Attendance - download and set up on this PC with one command (PowerShell):
#
#   irm https://raw.githubusercontent.com/ansshkki/Lab-FP-Emulator/main/install.ps1 | iex
#
# Downloads the newest version into C:\LabAttendance, then runs the setup (Setup.cmd).
# Running it again updates the program and keeps your data, certificates and settings
# (the data, certs and logs folders and config.json are never overwritten).
# Optional, before running: $env:LAB_DIR = 'D:\LabAttendance' to install elsewhere,
# $env:LAB_TOKEN = '<GitHub token>' if the repository is ever made private.
& {
  $ErrorActionPreference = 'Stop'
  $repo = if ($env:LAB_REPO) { $env:LAB_REPO } else { 'ansshkki/Lab-FP-Emulator' }
  $branch = if ($env:LAB_BRANCH) { $env:LAB_BRANCH } else { 'main' }
  $dir = if ($env:LAB_DIR) { $env:LAB_DIR } else { 'C:\LabAttendance' }
  $token = $env:LAB_TOKEN

  [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
  $tmp = Join-Path $env:TEMP ('lab-install-' + [guid]::NewGuid().ToString('N'))
  New-Item -ItemType Directory -Path $tmp | Out-Null
  try {
    $zip = Join-Path $tmp 'lab.zip'
    Write-Host "Downloading Lab Attendance (github.com/$repo)..." -ForegroundColor Cyan
    $old = $ProgressPreference; $ProgressPreference = 'SilentlyContinue'
    if ($token) {
      $headers = @{ Authorization = "Bearer $token"; Accept = 'application/vnd.github+json'; 'User-Agent' = 'lab-attendance-installer' }
      Invoke-WebRequest -UseBasicParsing -Uri "https://api.github.com/repos/$repo/zipball/$branch" -Headers $headers -OutFile $zip
    } else {
      Invoke-WebRequest -UseBasicParsing -Uri "https://github.com/$repo/archive/refs/heads/$branch.zip" -OutFile $zip
    }
    Expand-Archive -Path $zip -DestinationPath (Join-Path $tmp 'x')
    $ProgressPreference = $old
    $src = Get-ChildItem -Path (Join-Path $tmp 'x') -Directory | Select-Object -First 1

    New-Item -ItemType Directory -Force -Path $dir | Out-Null
    robocopy $src.FullName $dir /E /XD data logs certs node_modules .git /XF config.json /NFL /NDL /NJH /NJS /NP | Out-Null
    if ($LASTEXITCODE -ge 8) { throw "Copying the files to $dir failed (robocopy code $LASTEXITCODE)." }
    $global:LASTEXITCODE = 0
    Write-Host "Installed to $dir" -ForegroundColor Green
  } catch {
    $msg = $_.Exception.Message
    if ($msg -match '404|401|403') { $msg += ' - check the repository name (and the token, if it is private).' }
    Write-Host "Install failed: $msg" -ForegroundColor Red
    return
  } finally {
    Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue
    Remove-Item Env:\LAB_TOKEN -ErrorAction SilentlyContinue
  }

  Write-Host 'Starting the setup (it asks for administrator rights in a new window)...' -ForegroundColor Cyan
  Start-Process -FilePath (Join-Path $dir 'Setup.cmd') -WorkingDirectory $dir
}
