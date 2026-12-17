# Imports employees (enrollment number + name) from a ZKTeco attendance database (.mdb).
#   .\scripts\import-mdb.ps1 -Mdb "C:\path\to\att2000.mdb"
# Reads a temporary copy, so the program's database is never locked or changed.
# Existing employees get their name updated from the database; nobody is deleted.
param(
  [Parameter(Mandatory = $true)][string]$Mdb
)
$ErrorActionPreference = 'Stop'
if (-not (Test-Path -LiteralPath $Mdb)) { throw "File not found: $Mdb" }

$work = Join-Path ([IO.Path]::GetTempPath()) ("lab-import-" + [Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $work | Out-Null
try {
  $copy = Join-Path $work 'att.mdb'
  Copy-Item -LiteralPath $Mdb -Destination $copy

  $providers = (New-Object System.Data.OleDb.OleDbEnumerator).GetElements() | ForEach-Object { $_.SOURCES_NAME }
  $provider = @('Microsoft.ACE.OLEDB.16.0', 'Microsoft.ACE.OLEDB.12.0', 'Microsoft.Jet.OLEDB.4.0') | Where-Object { $providers -contains $_ } | Select-Object -First 1
  if (-not $provider) { throw 'No Access database driver found. Install "Microsoft Access Database Engine".' }

  $cn = New-Object System.Data.OleDb.OleDbConnection("Provider=$provider;Data Source=$copy;Mode=Read;")
  $cn.Open()
  try {
    $cmd = $cn.CreateCommand()
    $cmd.CommandText = 'SELECT Badgenumber, Name FROM USERINFO'
    $reader = $cmd.ExecuteReader()
    $rows = @()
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

  $json = Join-Path $work 'employees.json'
  [IO.File]::WriteAllText($json, (ConvertTo-Json -InputObject @($rows) -Depth 3), (New-Object Text.UTF8Encoding($false)))
  Write-Host "Read $($rows.Count) employees from the database."
  node --disable-warning=ExperimentalWarning (Join-Path $PSScriptRoot 'import-employees.js') $json
} finally {
  Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue
}
