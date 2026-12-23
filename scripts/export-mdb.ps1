# Writes the attendance tables the history screen needs from the program's database (.mdb) to a text file.
# Used by sync-mdb.js. Reads a temporary copy, so the program's database is never locked or changed.
# Fingerprint templates, photos and passwords are not read.
# Exit codes: 0 ok, 1 error, 3 no Access driver in this (32/64-bit) PowerShell.
param(
  [Parameter(Mandatory = $true)][string]$Mdb,
  [Parameter(Mandatory = $true)][string]$Out
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object Text.UTF8Encoding($false)

$providers = @((New-Object System.Data.OleDb.OleDbEnumerator).GetElements() | ForEach-Object { $_.SOURCES_NAME })
$provider = @('Microsoft.ACE.OLEDB.16.0', 'Microsoft.ACE.OLEDB.12.0', 'Microsoft.Jet.OLEDB.4.0') | Where-Object { $providers -contains $_ } | Select-Object -First 1
if (-not $provider) { exit 3 }

$tables = [ordered]@{
  USERINFO      = 'USERID', 'Badgenumber'
  CHECKINOUT    = 'USERID', 'CHECKTIME', 'CHECKTYPE', 'IsManual'
  CHECKEXACT    = 'EXACTID', 'USERID', 'CHECKTIME', 'CHECKTYPE', 'ISADD', 'ISDELETE'
  SchClass      = 'schClassid', 'schName', 'StartTime', 'EndTime', 'LateMinutes', 'EarlyMinutes', 'CheckIn', 'CheckOut', 'CheckInTime1', 'CheckInTime2', 'CheckOutTime1', 'CheckOutTime2'
  NUM_RUN       = 'NUM_RUNID', 'STARTDATE', 'CYLE', 'UNITS'
  NUM_RUN_DEIL  = 'NUM_RUNID', 'SDAYS', 'SCHCLASSID'
  USER_OF_RUN   = 'USERID', 'NUM_OF_RUN_ID', 'STARTDATE', 'ENDDATE'
  USER_TEMP_SCH = 'USERID', 'COMETIME', 'SCHCLASSID'
  USER_SPEDAY   = 'USERID', 'STARTSPECDAY', 'ENDSPECDAY', 'DATEID', 'YUANYING'
  LeaveClass    = 'LeaveId', 'LeaveName'
  HOLIDAYS      = 'STARTTIME', 'DURATION'
}
$required = 'USERINFO', 'CHECKINOUT', 'SchClass', 'NUM_RUN', 'NUM_RUN_DEIL', 'USER_OF_RUN'

$inv = [Globalization.CultureInfo]::InvariantCulture
$work = Join-Path ([IO.Path]::GetTempPath()) ('lab-sync-' + [Guid]::NewGuid().ToString('N'))
try {
  New-Item -ItemType Directory -Path $work | Out-Null
  $copy = Join-Path $work 'att.mdb'
  Copy-Item -LiteralPath $Mdb -Destination $copy
  $cn = New-Object System.Data.OleDb.OleDbConnection("Provider=$provider;Data Source=$copy;Mode=Read;")
  $cn.Open()
  $w = New-Object IO.StreamWriter($Out, $false, (New-Object Text.UTF8Encoding($false)))
  try {
    $have = @{}
    foreach ($c in $cn.GetSchema('Columns').Rows) { $have["$($c.TABLE_NAME).$($c.COLUMN_NAME)"] = $true }
    foreach ($t in $tables.Keys) {
      $cols = @($tables[$t] | Where-Object { $have["$t.$_"] })
      if (-not $cols.Count) {
        if ($required -contains $t) { throw "This is not an attendance database: table $t is missing." }
        continue
      }
      # "#table  col  col", then one tab-separated line per row. Values: d=date, n=number, s=text, empty=null.
      $w.WriteLine("#$t`t" + ($cols -join "`t"))
      $cmd = $cn.CreateCommand()
      $cmd.CommandText = "SELECT [$($cols -join '],[')] FROM [$t]"
      $r = $cmd.ExecuteReader()
      $n = $cols.Count
      $cells = New-Object string[] $n
      while ($r.Read()) {
        for ($i = 0; $i -lt $n; $i++) {
          $v = $r.GetValue($i)
          if ($v -is [DBNull]) { $cells[$i] = '' }
          elseif ($v -is [DateTime]) { $cells[$i] = 'd' + $v.ToString('yyyy-MM-dd HH:mm:ss', $inv) }
          elseif ($v -is [string]) { $cells[$i] = 's' + ($v -replace '[\t\r\n]+', ' ') }
          else { $cells[$i] = 'n' + [Convert]::ToString([Convert]::ToDouble($v), $inv) }
        }
        $w.WriteLine([string]::Join("`t", $cells))
      }
      $r.Close()
    }
  } finally {
    $w.Close()
    $cn.Close()
  }
} catch {
  Write-Output $_.Exception.Message
  exit 1
} finally {
  Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue
}
exit 0
