# Imports employees (enrollment number + name) from a ZKTeco attendance database (.mdb).
#   .\scripts\import-mdb.ps1 -Mdb "C:\path\to\att2000.mdb"
# Reads a temporary copy, so the program's database is never locked or changed.
# Existing employees get their name updated from the database; nobody is deleted.
# Exit codes: 0 ok, 1 other error, 2 database has no employees, 3 no Access driver in this (32/64-bit) PowerShell.
param(
  [Parameter(Mandatory = $true)][string]$Mdb
)
$ErrorActionPreference = 'Stop'
function Stop-With($code, $text) {
  if ($text) { Write-Host "   $text" -ForegroundColor Yellow }
  exit $code
}
if (-not (Test-Path -LiteralPath $Mdb)) { Stop-With 1 "File not found: $Mdb" }

$providers = @((New-Object System.Data.OleDb.OleDbEnumerator).GetElements() | ForEach-Object { $_.SOURCES_NAME })
$provider = @('Microsoft.ACE.OLEDB.16.0', 'Microsoft.ACE.OLEDB.12.0', 'Microsoft.Jet.OLEDB.4.0') | Where-Object { $providers -contains $_ } | Select-Object -First 1
if (-not $provider) { Stop-With 3 $null }

$work = Join-Path ([IO.Path]::GetTempPath()) ("lab-import-" + [Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $work | Out-Null
try {
  $copy = Join-Path $work 'att.mdb'
  Copy-Item -LiteralPath $Mdb -Destination $copy

  $rows = @()
  try {
    $cn = New-Object System.Data.OleDb.OleDbConnection("Provider=$provider;Data Source=$copy;Mode=Read;")
    $cn.Open()
    try {
      $cmd = $cn.CreateCommand()
      $cmd.CommandText = 'SELECT Badgenumber, Name FROM USERINFO'
      $reader = $cmd.ExecuteReader()
      while ($reader.Read()) {
        $rows += [pscustomobject]@{
          enrollNo = "$($reader['Badgenumber'])".Trim()
          name     = "$($reader['Name'])".Trim()
        }
      }
      $reader.Close()
    } finally {
      $cn.Close()
    }
  } catch {
    Stop-With 1 "Could not read the employee list from $Mdb : $($_.Exception.Message)"
  }

  if ($rows.Count -eq 0) { Stop-With 2 "$Mdb has no employees. Is it the database the attendance program really uses?" }

  $json = Join-Path $work 'employees.json'
  [IO.File]::WriteAllText($json, (ConvertTo-Json -InputObject @($rows) -Depth 3), (New-Object Text.UTF8Encoding($false)))
  Write-Host "   Read $($rows.Count) employees from the database."
  $node = if ($env:LAB_NODE) { $env:LAB_NODE } else { 'node' }
  & $node --disable-warning=ExperimentalWarning (Join-Path $PSScriptRoot 'import-employees.js') $json
  if ($LASTEXITCODE -ne 0) { Stop-With 1 'Saving the employees failed.' }
} finally {
  Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue
}
exit 0
