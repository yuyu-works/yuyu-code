// NetworkCategory numbers run in the opposite order to the firewall's profile bits.
export const readPolicy = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$policy = New-Object -ComObject HNetCfg.FwPolicy2
$ips = $env:YUYU_FIREWALL_IPS.Split(',')
$adapters = @(Get-NetIPAddress | Where-Object { $_.IPAddress -in $ips } |
  Select-Object -ExpandProperty InterfaceIndex -Unique)
$physical = @(Get-NetAdapter -Physical | Where-Object { $_.InterfaceIndex -in $adapters } |
  Select-Object -ExpandProperty InterfaceIndex)
if ($physical.Count) { $adapters = $physical }
$networks = @(Get-NetConnectionProfile)
$profiles = @(foreach ($index in $adapters) {
  $network = @($networks | Where-Object { $_.InterfaceIndex -eq $index })
  if ($network.Count -ne 1 -or $null -eq $network[0].NetworkCategory) { throw 'Unknown network' }
  $id = @(4,2,1)[[int]$network[0].NetworkCategory]
  if (!$id) { throw 'Unknown category' }
  @{
    physical = $index -in $physical
    id = $id
    enabled = $policy.FirewallEnabled($id)
    all = $policy.BlockAllInboundTraffic($id)
    defaultAction = $policy.DefaultInboundAction($id)
  }
})
$rules = @(foreach ($rule in $policy.Rules) {
  if (!$rule.Enabled -or $rule.Direction -ne 1 -or $rule.Protocol -notin 6,256) { continue }
  $app = [Environment]::ExpandEnvironmentVariables([string]$rule.ApplicationName).Replace('/','\')
  if ($app -and $app -ine $env:YUYU_FIREWALL_EXE) { continue }
  if ($rule.ServiceName -or $rule.LocalAppPackageId) { continue }
  $ports = [string]$rule.LocalPorts
  if (!$app -and ($rule.Action -ne 1 -or !$ports -or $ports -eq '*')) { continue }
  if ($ports -and $ports -ne '*' -and !($ports.Split(',') | Where-Object {
    $range = $_.Split('-')
    $range[0] -match '^\d+$' -and [int]$range[0] -le [int]$env:YUYU_FIREWALL_PORT -and
      [int]$range[-1] -ge [int]$env:YUYU_FIREWALL_PORT
  })) { continue }
  @{app=$app; profiles=$rule.Profiles; ports=$ports; action=$rule.Action}
})
$thirdParty = $false
try {
  foreach ($product in (New-Object -ComObject HNetCfg.FwProducts)) {
    # 2 is NET_FW_RULE_CATEGORY_FIREWALL: that product filters traffic instead of Windows.
    if (@($product.RuleCategories) -contains 2) { $thirdParty = $true }
  }
} catch {}
@{profiles=$profiles; rules=$rules; thirdParty=$thirdParty; modify=[int]$policy.LocalPolicyModifyState} | ConvertTo-Json -Depth 4 -Compress
`

// Start-Process joins ArgumentList with spaces. Pass the path as data in a single
// shell-neutral token, including when it contains quotes or PowerShell metacharacters.
export const allowPolicy = String.raw`
$ErrorActionPreference = 'Stop'
$program = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($env:YUYU_FIREWALL_EXE))
$profile = [int]$env:YUYU_FIREWALL_PROFILE
if ($profile -notin 1,2,4) { throw 'Unknown network' }
$script = @'
& {
  param([string]$program,[int]$profile)
  $ErrorActionPreference = 'Stop'
  Import-Module ($PSHOME + '\Modules\NetSecurity\NetSecurity.psd1')
  $exe = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($program))
  $networks = @('Private')
  if ($profile -eq 1) { $networks += 'Domain' }
  if ($profile -eq 4) { $networks += 'Public' }
  # Display names are not unique. Remove by rule object, never by display name.
  $blocks = @(Get-NetFirewallRule -PolicyStore PersistentStore |
    Where-Object { $_.Direction -eq 'Inbound' -and $_.Action -eq 'Block' } |
    Where-Object {
      $path = ($_ | Get-NetFirewallApplicationFilter).Program
      $path -and [Environment]::ExpandEnvironmentVariables($path).Replace('/','\') -ieq $exe
    })
  New-NetFirewallRule -DisplayName 'Yuyu Code' -Direction Inbound -Action Allow -Program $exe -Protocol TCP -Profile $networks | Out-Null
  foreach ($block in $blocks) {
    $scope = if ($block.Profile -eq 'Any') { 7 } else { [int]$block.Profile }
    $remaining = $scope -band (7 -bxor ($profile -bor 2))
    if ($remaining -eq $scope) { continue }
    if (!$remaining) {
      $block | Remove-NetFirewallRule
    } else {
      $names = @(if ($remaining -band 1) { 'Domain' }
                 if ($remaining -band 4) { 'Public' })
      $block | Set-NetFirewallRule -Profile $names
    }
  }
}
'@
try {
  Start-Process -FilePath "$PSHOME\powershell.exe" -Verb RunAs -Wait -WindowStyle Hidden -ArgumentList @(
    '-NoLogo','-NoProfile','-NonInteractive','-Command',('"' + $script + " '" + $program + "' " + $profile + '"')
  )
} catch {
  for ($e = $_.Exception; $e; $e = $e.InnerException) {
    if ($e.NativeErrorCode -eq 1223) { 'cancelled'; return }
  }
  throw
}
`
