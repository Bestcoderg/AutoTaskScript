param([AllowEmptyString()][string]$Output, [int]$NodeExit = 0)

$rows = [regex]::Matches($Output, '(?m)^\[MINI-SIGN\] (signed|already-signed|rejected|error)(?: (\d{1,12}))?[ \t\r]*$')
$failures = @($rows | Where-Object { $_.Groups[1].Value -in @('rejected', 'error') })
$codes = @($failures | ForEach-Object { $_.Groups[2].Value })
$signed = $rows | Where-Object { $_.Groups[1].Value -eq 'signed' } | Select-Object -First 1
$status = '[?] UNKNOWN'
$detail = 'No sign-in result was confirmed.'

if ($codes -contains '8040016') {
    $status = '[X] MANUAL VERIFICATION REQUIRED'
    $detail = '8040016: Open the official WeChat mini program, complete the verification and sign in manually.'
} elseif ($codes -contains '8040012') {
    $status = '[X] SIGN VERIFICATION REJECTED'
    $detail = '8040012: Sign-in verification was rejected. Open the official WeChat mini program to check for a slider and complete sign-in.'
} elseif ($codes -contains '801810') {
    $status = '[X] ACTIVITY BUSY'
    $detail = '801810: Activity busy or device token rejected. The mini sign request should not send X-LF-DXRisk-Token.'
} elseif ($codes -contains '10002') {
    $status = '[X] TOKEN EXPIRED'
    $detail = '10002: Open the official WeChat mini program and check your login.'
} elseif ($failures.Count -gt 0) {
    $code = $codes | Where-Object { $_ } | Select-Object -First 1
    if (-not $code -and $Output -match 'ETIMEDOUT|ECONNREFUSED|ENOTFOUND') {
        $status = '[X] NETWORK ERROR'
        $detail = 'Could not reach the sign-in service.'
    } else {
        $status = '[X] SIGN API REJECTED'
        $detail = if ($code) { "Sign-in rejected ($code)." } else { 'Sign-in was not confirmed by the service.' }
    }
} elseif ($signed) {
    $status = '[OK] sign success (new)'
    $detail = if ($signed.Groups[2].Success) { 'growth +' + $signed.Groups[2].Value } else { '' }
} elseif ($rows.Count -gt 0) {
    $status = '[OK] already signed today'
    $detail = ''
} elseif ($NodeExit -ne 0) {
    $status = '[X] SCRIPT CRASHED'
    $detail = "exit=$NodeExit"
}

[pscustomobject]@{ Status = $status; Detail = $detail }
