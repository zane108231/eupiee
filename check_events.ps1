Get-WinEvent -FilterHashtable @{LogName='System'; StartTime=(Get-Date).AddHours(-4)} -MaxEvents 3000 -ErrorAction SilentlyContinue |
  Where-Object { $_.LevelDisplayName -match 'Error|Warning' -and $_.ProviderName -match 'disk|Ntfs|volmgr|UASP|USB|stor|partmgr' } |
  Select-Object TimeCreated, ProviderName, Id, @{n='Msg';e={$_.Message.Substring(0,[Math]::Min(200,$_.Message.Length))}} |
  Format-Table -AutoSize | Out-String -Width 400
