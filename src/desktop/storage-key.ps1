# Validate Chromium's Local State key before Electron can replace an unreadable key.
# Input is a DPAPI-protected blob, never a plaintext provider key. Output is status only.
$ErrorActionPreference='Stop'
$keyBytes=$null
try {
 Add-Type -AssemblyName System.Security
 $inputValue=[Console]::In.ReadToEnd() | ConvertFrom-Json
 $bytes=[Convert]::FromBase64String($inputValue.encryptedKey)
 if($bytes.Length -le 5 -or [Text.Encoding]::ASCII.GetString($bytes,0,5) -ne 'DPAPI'){throw 'Unsupported key'}
 $blob=New-Object byte[] ($bytes.Length-5)
 [Array]::Copy($bytes,5,$blob,0,$blob.Length)
 $keyBytes=[Security.Cryptography.ProtectedData]::Unprotect($blob,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)
 if($keyBytes.Length -ne 32){throw 'Invalid key size'}
 [Console]::Write('OK')
} catch { exit 1 } finally {
 if($null -ne $keyBytes){[Array]::Clear($keyBytes,0,$keyBytes.Length)}
}
