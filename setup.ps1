# Lab Attendance - full setup of the server PC in one step.
#
#   Right-click Setup.cmd -> Run as administrator   (or double-click it; it asks for administrator rights)
#   or in PowerShell:  powershell -ExecutionPolicy Bypass -File .\setup.ps1
#
# What it does (safe to run again at any time, e.g. after the PC's IP address changes):
#   1. Installs Node.js if it is missing (official installer from nodejs.org, checksum verified).
#   2. Finds this PC's lab network address.
#   3. Gets an https certificate: from Let's Encrypt for your own domain (-Domain), or a lab certificate
#      for the IP address (phones install it once).
#   4. Writes the web settings into config.json.
#   5. Asks for the admin password (first time only).
#   6. Imports employees from the attendance program's database (asks for the path; default \\server\Share\ATTBACKUP.MDB).
#   7. Opens the firewall for the app and the attendance program.
#   8. Runs the server in the background, starting automatically with Windows.
#
# Options:
#   -Ip 192.168.1.10          use this address instead of detecting it
#   -LabNetwork 192.168.1.0/24  phones' network, if different from this PC's network
#   -Port 443                 web port (default: 443 if free, otherwise 8443)
#   -Mdb "\\server\Share\ATTBACKUP.MDB"  attendance database to import employees from (skips the question)
#   -Domain attendance.example.com   use your own domain with a free Let's Encrypt certificate
#   -CloudflareToken xxx      (with -Domain) the domain is at Cloudflare: DNS records and renewals are automatic
#   -NoDomain                 use the IP address and the lab certificate, without asking about a domain
#   -Remove                   stop the server and remove the automatic start and firewall rules
param(
  [string]$Ip,
  [string]$LabNetwork,
  [int]$Port = 0,
  [string]$Mdb,
  [string]$Domain,
  [string]$CloudflareToken,
  [switch]$NoDomain,
  [switch]$Remove
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$taskName = 'Lab Attendance'
$syncTaskName = 'Lab Attendance Sync'
$fwGroup = 'Lab Attendance'

function Step($text) { Write-Host ''; Write-Host "== $text" -ForegroundColor Cyan }
function Ok($text) { Write-Host "   $text" -ForegroundColor Green }
function Info($text) { Write-Host "   $text" }
function Fail($text) {
  Write-Host ''
  Write-Host "SETUP STOPPED: $text" -ForegroundColor Red
  if ($script:setupLog) {
    Write-Host "Everything shown here is saved in $script:setupLog"
    try { Stop-Transcript | Out-Null } catch { }
  }
  Read-Host 'Press Enter to close'
  exit 1
}

# ---------- run as administrator ----------
$me = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $me.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  $args2 = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', "`"$($MyInvocation.MyCommand.Path)`"")
  foreach ($k in $PSBoundParameters.Keys) {
    $v = $PSBoundParameters[$k]
    if ($v -is [switch]) { if ($v) { $args2 += "-$k" } } else { $args2 += "-$k"; $args2 += "`"$v`"" }
  }
  Start-Process powershell.exe -Verb RunAs -ArgumentList $args2
  exit
}
Set-Location $root

# Keep a copy of everything this window shows, to find out what went wrong if setup stops.
$logDir = Join-Path $root 'logs'
New-Item -ItemType Directory -Force -Path $logDir | Out-Null
$script:setupLog = Join-Path $logDir ('setup-' + (Get-Date -Format 'yyyyMMdd-HHmmss') + '.log')
try { Start-Transcript -Path $script:setupLog | Out-Null } catch { $script:setupLog = $null }
Write-Host "Lab Attendance setup  (PowerShell $($PSVersionTable.PSVersion), $([Environment]::OSVersion.VersionString))"

function Stop-LabServer {
  if (Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue) {
    Stop-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
  }
  # A server started by this script runs "node ... <this folder>\src\index.js".
  $entry = (Join-Path $root 'src\index.js')
  Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -and $_.CommandLine.Contains($entry) } |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
  Start-Sleep -Milliseconds 800
}

if ($Remove) {
  Step 'Removing the background server'
  Stop-LabServer
  Unregister-ScheduledTask -TaskName $taskName -Confirm:$false -ErrorAction SilentlyContinue
  Unregister-ScheduledTask -TaskName $syncTaskName -Confirm:$false -ErrorAction SilentlyContinue
  Get-NetFirewallRule -Group $fwGroup -ErrorAction SilentlyContinue | Remove-NetFirewallRule
  Ok 'Stopped. Automatic start and firewall rules removed. Your data in the "data" folder is kept.'
  Read-Host 'Press Enter to close'
  exit 0
}

try {
  # ---------- 1. Node.js ----------
  Step 'Node.js'
  function Node-Ok($path) {
    if (-not $path -or -not (Test-Path $path)) { return $false }
    try { $v = ((& $path --version) | Out-String).Trim() -replace '^v', '' } catch { return $false }
    if ($v -notmatch '^(\d+)\.(\d+)\.') { return $false }
    $major = [int]$Matches[1]; $minor = [int]$Matches[2]
    return ($major -gt 22) -or ($major -eq 22 -and $minor -ge 13)
  }
  # The first Node.js new enough: the standard install folder first, then whatever is on PATH.
  function Find-Node {
    $candidates = @("$env:ProgramFiles\nodejs\node.exe", "${env:ProgramFiles(x86)}\nodejs\node.exe")
    $candidates += @(Get-Command node.exe -All -ErrorAction SilentlyContinue | ForEach-Object { $_.Source })
    foreach ($c in $candidates) { if ($c -and (Node-Ok $c)) { return $c } }
    return $null
  }
  # Downloads the current LTS installer from nodejs.org, checks it against the published SHA-256, installs it.
  function Install-Node {
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
    $oldProgress = $ProgressPreference; $ProgressPreference = 'SilentlyContinue'
    try {
      $arch = if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64' -or $env:PROCESSOR_ARCHITEW6432 -eq 'ARM64') { 'arm64' } elseif ([Environment]::Is64BitOperatingSystem) { 'x64' } else { 'x86' }
      $index = Invoke-RestMethod -UseBasicParsing -Uri 'https://nodejs.org/dist/index.json'
      $release = $index | Where-Object { $_.lts -and ($_.files -contains "win-$arch-msi") } | Select-Object -First 1
      if (-not $release) { throw "No Node.js LTS installer found for $arch." }
      $name = "node-$($release.version)-$arch.msi"
      $msi = Join-Path $env:TEMP $name
      Info "Downloading $name from nodejs.org..."
      Invoke-WebRequest -UseBasicParsing -Uri "https://nodejs.org/dist/$($release.version)/$name" -OutFile $msi
      $sums = (Invoke-WebRequest -UseBasicParsing -Uri "https://nodejs.org/dist/$($release.version)/SHASUMS256.txt").Content
      if ($sums -is [byte[]]) { $sums = [Text.Encoding]::ASCII.GetString($sums) }
      $line = ($sums -split "`n") | Where-Object { $_.Trim().EndsWith(" $name") } | Select-Object -First 1
      if (-not $line) { throw "No checksum published for $name." }
      $expected = ($line.Trim() -split '\s+')[0]
      $actual = (Get-FileHash -LiteralPath $msi -Algorithm SHA256).Hash
      if ($actual -ne $expected.ToUpper()) { Remove-Item -LiteralPath $msi -Force; throw 'The downloaded installer is damaged (checksum mismatch). Run setup again.' }
      Info 'Installing (about a minute)...'
      $p = Start-Process msiexec.exe -ArgumentList "/i `"$msi`" /qn /norestart" -Wait -PassThru
      Remove-Item -LiteralPath $msi -Force -ErrorAction SilentlyContinue
      if ($p.ExitCode -ne 0 -and $p.ExitCode -ne 3010) { throw "The Node.js installer failed (code $($p.ExitCode))." }
    } finally {
      $ProgressPreference = $oldProgress
    }
    $env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User')
  }

  $node = Find-Node
  if (-not $node) {
    Info 'Node.js 22.13 or newer is not installed.'
    try { Install-Node } catch { Fail "Could not install Node.js: $($_.Exception.Message) You can install the LTS version from https://nodejs.org yourself, then run setup again." }
    $node = Find-Node
    if (-not $node) { Fail 'Node.js was installed but cannot be found. Restart the PC and run setup again.' }
  }
  $nodeVersion = ((& $node --version) | Out-String).Trim()
  Ok "Node.js $nodeVersion at $node"

  # ---------- 2. network ----------
  Step 'Network'
  Stop-LabServer   # frees the ports if an older copy is running
  if (-not $Ip) {
    $route = Get-NetRoute -DestinationPrefix '0.0.0.0/0' -ErrorAction SilentlyContinue |
      Sort-Object { $_.RouteMetric + (Get-NetIPInterface -InterfaceIndex $_.InterfaceIndex -AddressFamily IPv4).InterfaceMetric } |
      Select-Object -First 1
    if (-not $route) { Fail 'This PC is not connected to a network. Connect it to the lab network and run setup again.' }
    $addr = Get-NetIPAddress -InterfaceIndex $route.InterfaceIndex -AddressFamily IPv4 | Where-Object { $_.IPAddress -notlike '169.254.*' } | Select-Object -First 1
    $Ip = $addr.IPAddress
    $prefix = $addr.PrefixLength
  } else {
    $addr = Get-NetIPAddress -IPAddress $Ip -ErrorAction SilentlyContinue
    if (-not $addr) { Fail "This PC has no address $Ip." }
    $prefix = $addr.PrefixLength
  }
  if (-not $LabNetwork) {
    $ipBytes = ([Net.IPAddress]::Parse($Ip)).GetAddressBytes()
    [Array]::Reverse($ipBytes)
    $ipNum = [BitConverter]::ToUInt32($ipBytes, 0)
    $mask = [uint32]([math]::Pow(2, 32) - [math]::Pow(2, 32 - $prefix))
    $netBytes = [BitConverter]::GetBytes([uint32]($ipNum -band $mask))
    [Array]::Reverse($netBytes)
    $LabNetwork = "$(([Net.IPAddress]$netBytes).ToString())/$prefix"
  }
  Ok "This PC: $Ip   Phones allowed from: $LabNetwork"

  if ($Port -eq 0) {
    $busy = Get-NetTCPConnection -State Listen -LocalPort 443 -ErrorAction SilentlyContinue
    if ($busy) { $Port = 8443; Info 'Port 443 is used by another program, using 8443.' } else { $Port = 443 }
  } elseif (Get-NetTCPConnection -State Listen -LocalPort $Port -ErrorAction SilentlyContinue) {
    Fail "Port $Port is used by another program. Run setup with another port, e.g. -Port 8443."
  }
  $zkBusy = @(Get-NetTCPConnection -State Listen -LocalPort 4370 -ErrorAction SilentlyContinue) + @(Get-NetUDPEndpoint -LocalPort 4370 -ErrorAction SilentlyContinue)
  if ($zkBusy.Count -gt 0) {
    $names = ($zkBusy | ForEach-Object { (Get-Process -Id $_.OwningProcess -ErrorAction SilentlyContinue).ProcessName } | Sort-Object -Unique) -join ', '
    Fail "Port 4370 (attendance device port) is used by another program on this PC: $names. Close it and run setup again."
  }

  # ---------- 3. certificate ----------
  Step 'Certificate'
  if (-not $Domain -and -not $NoDomain) {
    $Domain = (& $node scripts\setup-config.js --show domain | Out-String).Trim()
    if (-not $Domain -and -not (Test-Path (Join-Path $root 'certs\lab-ca.pfx'))) {
      Info 'With your own domain (e.g. attendance.yourlab.com) phones need no certificate install.'
      $Domain = (Read-Host '   Domain name (leave empty to use the IP address)').Trim().ToLower()
    }
  }
  if ($NoDomain) { $Domain = '' }
  if ($Domain) {
    if (-not (Test-Path (Join-Path $root 'certs\acme-account.pem'))) {
      Info "The certificate comes from Let's Encrypt (free). Their terms: https://letsencrypt.org/repository/"
      $agree = Read-Host '   Do you agree to the Let''s Encrypt Subscriber Agreement? (y/n)'
      if ($agree -notmatch '^(y|yes)$') { Info 'Not agreed: using the IP address instead.'; $Domain = '' }
    }
  }
  if ($Domain) {
    $savedToken = (& $node scripts\setup-config.js --show has-token | Out-String).Trim()
    if (-not $CloudflareToken -and $savedToken -ne 'yes') {
      Info 'If the domain is at Cloudflare, an API token (permission: Zone > DNS > Edit) makes everything'
      Info 'automatic, including renewals. Without it you add two DNS records by hand, and run setup again every ~2 months.'
      $t = Read-Host '   Cloudflare API token (press Enter to skip)' -AsSecureString
      $CloudflareToken = [Runtime.InteropServices.Marshal]::PtrToStringBSTR([Runtime.InteropServices.Marshal]::SecureStringToBSTR($t))
    }
    $env:LAB_CF_TOKEN = $CloudflareToken
    & $node scripts\setup-domain.js $Domain $Ip
    $code = $LASTEXITCODE
    if ($code -ne 0) { Remove-Item Env:\LAB_CF_TOKEN; Fail 'Could not get the certificate for the domain (see above). Run setup again, or use -NoDomain.' }
    Step 'Settings'
    & $node scripts\setup-config.js --ip $Ip --port $Port --network $LabNetwork --domain $Domain
    $code = $LASTEXITCODE
    Remove-Item Env:\LAB_CF_TOKEN
    if ($code -ne 0) { Fail 'Could not write config.json.' }
    $hostName = $Domain
  } else {
    $certDir = Join-Path $root 'certs'
    New-Item -ItemType Directory -Force -Path $certDir | Out-Null
    $passFile = Join-Path $certDir 'lab-pfx-passphrase.txt'
    if (-not (Test-Path $passFile)) {
      $bytes = New-Object byte[] 24
      [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
      [IO.File]::WriteAllText($passFile, [Convert]::ToBase64String($bytes))
    }
    $passText = ([IO.File]::ReadAllText($passFile)).Trim()
    $pass = ConvertTo-SecureString $passText -AsPlainText -Force
    $caPfx = Join-Path $certDir 'lab-ca.pfx'
    $serverPfx = Join-Path $certDir 'lab-server.pfx'
    $caPublic = Join-Path $root 'public\ca\lab-ca.crt'
    New-Item -ItemType Directory -Force -Path (Split-Path $caPublic) | Out-Null
    $pfxOptions = @{}
    if ((Get-Command Export-PfxCertificate).Parameters.ContainsKey('CryptoAlgorithmOption')) { $pfxOptions.CryptoAlgorithmOption = 'AES256_SHA256' }

    # The lab's own certificate authority: created once, so phones trust it only once.
    if (Test-Path $caPfx) {
      $ca = Import-PfxCertificate -FilePath $caPfx -CertStoreLocation Cert:\CurrentUser\My -Password $pass -Exportable
    } else {
      $ca = New-SelfSignedCertificate -Subject 'CN=Lab Attendance Local CA' -FriendlyName 'Lab Attendance Local CA' `
        -KeyUsage CertSign, CRLSign, DigitalSignature -TextExtension @('2.5.29.19={critical}{text}ca=true&pathlength=0') `
        -KeyAlgorithm RSA -KeyLength 2048 -HashAlgorithm SHA256 -KeyExportPolicy Exportable `
        -NotAfter (Get-Date).AddYears(20) -CertStoreLocation Cert:\CurrentUser\My
      Export-PfxCertificate -Cert $ca -FilePath $caPfx -Password $pass @pfxOptions | Out-Null
      Info 'Created the lab certificate authority (phones install it once).'
    }
    Export-Certificate -Cert $ca -FilePath $caPublic -Type CERT | Out-Null

    # The server certificate: renewed when the address changed or it is close to expiring.
    $needNew = $true
    if (Test-Path $serverPfx) {
      try {
        $old = New-Object Security.Cryptography.X509Certificates.X509Certificate2($serverPfx, $passText)
        $san = ($old.Extensions | Where-Object { $_.Oid.Value -eq '2.5.29.17' }).Format($false)
        if ($san -match [regex]::Escape($Ip) -and $old.NotAfter -gt (Get-Date).AddDays(60) -and $old.Issuer -eq $ca.Subject) { $needNew = $false }
      } catch { $needNew = $true }
    }
    if ($needNew) {
      $srv = New-SelfSignedCertificate -Subject "CN=$Ip" -Signer $ca `
        -TextExtension @("2.5.29.17={text}IPAddress=$Ip&IPAddress=127.0.0.1&DNS=localhost", '2.5.29.37={text}1.3.6.1.5.5.7.3.1') `
        -KeyUsage DigitalSignature, KeyEncipherment -KeyAlgorithm RSA -KeyLength 2048 -HashAlgorithm SHA256 `
        -KeyExportPolicy Exportable -NotAfter (Get-Date).AddDays(800) -CertStoreLocation Cert:\CurrentUser\My
      Export-PfxCertificate -Cert $srv -FilePath $serverPfx -Password $pass -ChainOption BuildChain @pfxOptions | Out-Null
      Remove-Item -LiteralPath "Cert:\CurrentUser\My\$($srv.Thumbprint)" -Force
      Ok "New certificate for $Ip (valid until $((Get-Date).AddDays(800).ToString('yyyy-MM-dd')))."
    } else {
      Ok 'Certificate is still valid.'
    }
    Remove-Item -LiteralPath "Cert:\CurrentUser\My\$($ca.Thumbprint)" -Force -ErrorAction SilentlyContinue

    Step 'Settings'
    $env:LAB_PFX_PASSPHRASE = $passText
    & $node scripts\setup-config.js --ip $Ip --port $Port --network $LabNetwork --pfx 'certs/lab-server.pfx'
    $code = $LASTEXITCODE
    Remove-Item Env:\LAB_PFX_PASSPHRASE
    if ($code -ne 0) { Fail 'Could not write config.json.' }
    $hostName = $Ip
  }

  # ---------- 5. admin password ----------
  Step 'Admin password'
  & $node --disable-warning=ExperimentalWarning scripts\admin-password.js --check
  if ($LASTEXITCODE -eq 0) {
    Ok 'Already set. (To change it later: npm run admin-password)'
  } else {
    while ($true) {
      $a = Read-Host '   Choose the admin password (8+ characters)' -AsSecureString
      $b = Read-Host '   Type it again' -AsSecureString
      $pa = [Runtime.InteropServices.Marshal]::PtrToStringBSTR([Runtime.InteropServices.Marshal]::SecureStringToBSTR($a))
      $pb = [Runtime.InteropServices.Marshal]::PtrToStringBSTR([Runtime.InteropServices.Marshal]::SecureStringToBSTR($b))
      if ($pa -ne $pb) { Write-Host '   The two passwords are different. Try again.' -ForegroundColor Yellow; continue }
      if ($pa.Length -lt 8) { Write-Host '   Too short. Try again.' -ForegroundColor Yellow; continue }
      $env:LAB_ADMIN_PASSWORD = $pa
      & $node --disable-warning=ExperimentalWarning scripts\admin-password.js | Out-Null
      Remove-Item Env:\LAB_ADMIN_PASSWORD
      $pa = $null; $pb = $null
      Ok 'Saved.'
      break
    }
  }

  # ---------- 6. employees ----------
  Step 'Employees'
  $defaultMdb = '\\server\Share\ATTBACKUP.MDB'
  try {   # the path from an earlier setup
    $saved = ([IO.File]::ReadAllText((Join-Path $root 'config.json')) | ConvertFrom-Json).attendanceDb.path
    if ($saved) { $defaultMdb = $saved }
  } catch { }
  if (-not $Mdb) {
    Info "Employees (numbers and names) are copied from the attendance program's database."
    $answer = (Read-Host "   Database path (Enter = $defaultMdb, or type skip)").Trim().Trim('"')
    if (-not $answer) { $Mdb = $defaultMdb } elseif ($answer -ne 'skip') { $Mdb = $answer }
  }
  while ($Mdb -and -not (Test-Path -LiteralPath $Mdb)) {
    Write-Host "   Not found: $Mdb" -ForegroundColor Yellow
    $Mdb = (Read-Host '   Type another path, or press Enter to skip').Trim().Trim('"')
  }
  $import = Join-Path $root 'scripts\import-mdb.ps1'
  $ps64 = "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe"
  $ps32 = "$env:SystemRoot\SysWOW64\WindowsPowerShell\v1.0\powershell.exe"
  $env:LAB_NODE = $node
  while ($Mdb) {
    Info "Importing from $Mdb"
    & $ps64 -NoProfile -ExecutionPolicy Bypass -File $import -Mdb $Mdb
    $code = $LASTEXITCODE
    if ($code -eq 3 -and (Test-Path $ps32)) {   # no 64-bit Access driver: the attendance program's 32-bit one usually exists
      & $ps32 -NoProfile -ExecutionPolicy Bypass -File $import -Mdb $Mdb
      $code = $LASTEXITCODE
    }
    if ($code -eq 0) {
      & $node scripts\setup-config.js --mdb $Mdb   # the history screen reads the same database
      if ($LASTEXITCODE -ne 0) { Fail 'Could not write config.json.' }
      break
    }
    if ($code -eq 3) {
      Write-Host '   No Access database driver on this PC. Install "Microsoft Access Database Engine", or add employees on the admin page.' -ForegroundColor Yellow
      break
    }
    $Mdb = (Read-Host '   Type another database path, or press Enter to skip').Trim().Trim('"')
    while ($Mdb -and -not (Test-Path -LiteralPath $Mdb)) {
      Write-Host "   Not found: $Mdb" -ForegroundColor Yellow
      $Mdb = (Read-Host '   Type another path, or press Enter to skip').Trim().Trim('"')
    }
  }
  if (-not $Mdb) { Info 'No employees imported. Add them on the admin page, or run setup again to import them.' }
  Remove-Item Env:\LAB_NODE -ErrorAction SilentlyContinue

  # ---------- 6b. attendance history: re-read the database every 10 minutes ----------
  Step 'Attendance history'
  $historyDb = $null
  try { $historyDb = ([IO.File]::ReadAllText((Join-Path $root 'config.json')) | ConvertFrom-Json).attendanceDb.path } catch { }
  Unregister-ScheduledTask -TaskName $syncTaskName -Confirm:$false -ErrorAction SilentlyContinue
  if (-not $historyDb) {
    Info 'No attendance database: the history screen will show app punches only.'
  } else {
    $syncLog = Join-Path $root 'logs\sync.log'
    if ((Test-Path $syncLog) -and (Get-Item $syncLog).Length -gt 2MB) { Move-Item $syncLog "$syncLog.old" -Force }
    $syncLine = "/c `"`"$node`" --disable-warning=ExperimentalWarning `"$(Join-Path $root 'scripts\sync-mdb.js')`" >> `"$syncLog`" 2>&1`""
    $syncSettings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable `
      -ExecutionTimeLimit (New-TimeSpan -Minutes 8) -MultipleInstances IgnoreNew
    $syncTrigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(10) -RepetitionInterval (New-TimeSpan -Minutes 10)
    function Test-Sync($action, $principal) {
      Register-ScheduledTask -TaskName $syncTaskName -Action $action -Trigger $syncTrigger -Principal $principal -Settings $syncSettings -Force | Out-Null
      $statusFile = Join-Path $root 'data\history-status.json'
      Remove-Item -LiteralPath $statusFile -Force -ErrorAction SilentlyContinue
      Start-ScheduledTask -TaskName $syncTaskName
      for ($i = 0; $i -lt 180; $i++) {
        Start-Sleep -Seconds 1
        if (Test-Path $statusFile) { Start-Sleep -Milliseconds 300; return ([IO.File]::ReadAllText($statusFile) | ConvertFrom-Json) }
      }
      return [pscustomobject]@{ ok = $false; error = 'it took too long' }
    }
    Info "Reading $historyDb"
    $action = New-ScheduledTaskAction -Execute "$env:SystemRoot\System32\cmd.exe" -Argument $syncLine -WorkingDirectory $root
    $result = Test-Sync $action (New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest)
    if ($result.ok) {
      Ok 'Connected. It is read again every 10 minutes.'
    } else {
      # Windows itself often may not open a shared folder on another PC, but the logged-in user may.
      Info 'The background service cannot open it. Trying with your Windows user...'
      $hidden = New-ScheduledTaskAction -Execute "$env:SystemRoot\System32\wscript.exe" -Argument "//B `"$(Join-Path $root 'scripts\sync-hidden.vbs')`" `"$node`"" -WorkingDirectory $root
      $userName = [Security.Principal.WindowsIdentity]::GetCurrent().Name
      $result = Test-Sync $hidden (New-ScheduledTaskPrincipal -UserId $userName -LogonType Interactive -RunLevel Highest)
      if ($result.ok) { Ok "Connected. It is read again every 10 minutes while $userName is logged in to this PC." }
      else { Write-Host "   Not connected: $($result.error)" -ForegroundColor Yellow; Info 'Everything else works. It keeps trying every 10 minutes; the admin page shows the result.' }
    }
  }

  # ---------- 7. firewall ----------
  Step 'Firewall'
  Get-NetFirewallRule -Group $fwGroup -ErrorAction SilentlyContinue | Remove-NetFirewallRule
  New-NetFirewallRule -DisplayName 'Lab Attendance app (HTTPS)' -Group $fwGroup -Direction Inbound -Protocol TCP -LocalPort $Port -Action Allow -Profile Any | Out-Null
  New-NetFirewallRule -DisplayName 'Lab Attendance device port (TCP)' -Group $fwGroup -Direction Inbound -Protocol TCP -LocalPort 4370 -Action Allow -Profile Any | Out-Null
  New-NetFirewallRule -DisplayName 'Lab Attendance device port (UDP)' -Group $fwGroup -Direction Inbound -Protocol UDP -LocalPort 4370 -Action Allow -Profile Any | Out-Null
  Ok "Open: TCP $Port, TCP+UDP 4370."

  # ---------- 8. background server ----------
  Step 'Server'
  # The server's own messages go to logs\server.log (kept small: the old one is renamed past 5 MB).
  $serverLog = Join-Path $root 'logs\server.log'
  if ((Test-Path $serverLog) -and (Get-Item $serverLog).Length -gt 5MB) { Move-Item $serverLog "$serverLog.old" -Force }
  $entry = Join-Path $root 'src\index.js'
  $cmdLine = "/c `"`"$node`" --disable-warning=ExperimentalWarning `"$entry`" >> `"$serverLog`" 2>&1`""
  $action = New-ScheduledTaskAction -Execute "$env:SystemRoot\System32\cmd.exe" -Argument $cmdLine -WorkingDirectory $root
  $trigger = New-ScheduledTaskTrigger -AtStartup
  $principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
  $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable `
    -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew
  Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Force | Out-Null
  Start-ScheduledTask -TaskName $taskName

  $up = $false
  for ($i = 0; $i -lt 30 -and -not $up; $i++) {
    Start-Sleep -Seconds 1
    try { $c = New-Object Net.Sockets.TcpClient; $c.Connect('127.0.0.1', $Port); $c.Close(); $up = $true } catch { }
  }
  function Show-ServerLog {
    if (Test-Path $serverLog) {
      Write-Host '   Last lines of logs\server.log:'
      Get-Content $serverLog -Tail 15 | ForEach-Object { Write-Host "     $_" }
    }
  }
  if (-not $up) { Show-ServerLog; Fail 'The server did not start (see the lines above).' }
  Ok 'Running, and starts automatically with Windows.'

  $nodeIds = @(Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -and $_.CommandLine.Contains($entry) } | ForEach-Object { $_.ProcessId })
  $udp = @(Get-NetUDPEndpoint -LocalPort 4370 -ErrorAction SilentlyContinue | Where-Object { $nodeIds -contains $_.OwningProcess })
  $tcp = @(Get-NetTCPConnection -State Listen -LocalPort 4370 -ErrorAction SilentlyContinue | Where-Object { $nodeIds -contains $_.OwningProcess })
  if ($udp.Count -and $tcp.Count) { Ok 'Device port 4370 is open (UDP and TCP).' }
  else { Show-ServerLog; Fail 'The server is not listening on port 4370 (see the lines above).' }

  $base = if ($Port -eq 443) { "https://$hostName" } else { "https://${hostName}:$Port" }
  Write-Host ''
  Write-Host '================ READY ================' -ForegroundColor Green
  Write-Host "  Admin page (this PC or any lab PC):  $base/admin/"
  Write-Host "  Phone app (employees, lab Wi-Fi):    $base/app/"
  if (-not $Domain) { Write-Host "  Phone certificate (install once):    $base/ca/lab-ca.crt" }
  Write-Host ''
  Write-Host '  Attendance program: add a device with'
  Write-Host "     IP $Ip, port 4370, machine number 2, comm key 0"
  Write-Host ''
  if ($Domain) {
    if (-not $CloudflareToken) { Write-Host '  Without Cloudflare: run this setup again every ~2 months to renew the certificate,' ; Write-Host '  and if this PC gets a different IP address.' }
  } else {
    Write-Host '  The browser shows a certificate warning on this PC until it trusts lab-ca.crt: Advanced -> Continue.'
    Write-Host '  Run this setup again if this PC gets a different IP address.'
  }
  Write-Host '======================================='
  Start-Process "$base/admin/"
  try { Stop-Transcript | Out-Null } catch { }
  Read-Host 'Press Enter to close'
} catch {
  Fail $_.Exception.Message
}
