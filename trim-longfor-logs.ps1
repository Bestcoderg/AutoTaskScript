# Trim Longfor summary logs to a rolling retention window.
# Each record starts with a separator line followed by "[yyyy-MM-dd HH:mm:ss]".
param(
    [int]$Days = 100,
    [string[]]$Files
)

$ErrorActionPreference = 'Stop'
if ($Days -lt 1) { $Days = 1 }
if (-not $Files -or $Files.Count -eq 0) {
    $Files = @(
        (Join-Path $PSScriptRoot 'logs\summary.log'),
        (Join-Path $PSScriptRoot 'logs\summary_app.log')
    )
}

$cutoff = (Get-Date).Date.AddDays(-($Days - 1))
$pattern = [regex]'(?m)^={10,}\r?\n\[(\d{4}-\d{2}-\d{2})'

foreach ($file in $Files) {
    if (-not (Test-Path -LiteralPath $file)) { continue }

    $text = [System.IO.File]::ReadAllText($file, [System.Text.Encoding]::UTF8)
    $found = $pattern.Matches($text)
    if ($found.Count -eq 0) { continue }

    $keepIndex = -1
    for ($i = 0; $i -lt $found.Count; $i++) {
        $recordDate = [datetime]::ParseExact($found[$i].Groups[1].Value, 'yyyy-MM-dd', $null)
        if ($recordDate -ge $cutoff) { $keepIndex = $i; break }
    }
    # If every record is older than the window, keep only the latest one.
    if ($keepIndex -lt 0) { $keepIndex = $found.Count - 1 }
    if ($keepIndex -eq 0) { continue }

    $trimmed = $text.Substring($found[$keepIndex].Index)
    $temp = "$file.tmp"
    [System.IO.File]::WriteAllText($temp, $trimmed, (New-Object System.Text.UTF8Encoding($false)))
    Move-Item -LiteralPath $temp -Destination $file -Force
    Write-Host "[trim] removed $keepIndex record(s) from $file (kept from $($found[$keepIndex].Groups[1].Value))"
}
# Remove temp capture files left behind by interrupted runs.
if (-not $PSBoundParameters.ContainsKey('Files')) {
    Get-ChildItem -Path (Join-Path $PSScriptRoot 'logs\longfor_run_*.tmp') -File -ErrorAction SilentlyContinue |
        Where-Object { $_.LastWriteTime -lt (Get-Date).AddDays(-2) } |
        ForEach-Object {
            Remove-Item -LiteralPath $_.FullName -Force
            Write-Host "[trim] removed stale temp $($_.Name)"
        }
}