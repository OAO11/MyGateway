# Held by a short-lived helper, with all file operations performed here through literal FileStream paths.
# Commands and contents arrive on stdin. No command is evaluated and no backup files are created.
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [System.Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$streams = [System.Collections.Generic.List[System.IO.FileStream]]::new()
function Reply($value) { [Console]::Out.WriteLine(($value | ConvertTo-Json -Compress -Depth 8)); [Console]::Out.Flush() }
function Read-Stream($stream) {
    if ($stream.Length -gt 268435456) { throw 'INDEX_TOO_LARGE' }
    $stream.Position = 0
    $bytes = New-Object byte[] ([int]$stream.Length)
    $offset = 0
    while ($offset -lt $bytes.Length) {
        $read = $stream.Read($bytes, $offset, $bytes.Length - $offset)
        if ($read -eq 0) { break }
        $offset += $read
    }
    if ($offset -ne $bytes.Length) { throw 'INDEX_READ_INCOMPLETE' }
    return ,$bytes
}
try {
    $line = [Console]::In.ReadLine()
    if ($null -eq $line) { exit 0 }
    $request = $line | ConvertFrom-Json
    $paths = @($request.paths)
    if ($paths.Count -gt 1000) { throw 'TOO_MANY_INDEXES' }
    $deadline = [DateTime]::UtcNow.AddMilliseconds(3000)
    do {
        try {
            foreach ($file in $paths) {
                if (-not [System.IO.Path]::IsPathRooted([string]$file)) { throw 'INDEX_PATH_INVALID' }
                $stream = [System.IO.File]::Open([string]$file, [System.IO.FileMode]::Open, [System.IO.FileAccess]::ReadWrite, [System.IO.FileShare]::None)
                $streams.Add($stream)
            }
            break
        } catch [System.IO.IOException] {
            foreach ($stream in $streams) { $stream.Dispose() }; $streams.Clear()
            if ([DateTime]::UtcNow -ge $deadline) { throw 'INDEX_BUSY' }
            Start-Sleep -Milliseconds 100
        }
    } while ($true)
    $files = @()
    for ($i = 0; $i -lt $streams.Count; $i++) { $files += @{ index = $i; content = [Convert]::ToBase64String((Read-Stream $streams[$i])) } }
    Reply @{ ok = $true; files = @($files) }
    while ($null -ne ($line = [Console]::In.ReadLine())) {
        $command = $line | ConvertFrom-Json
        if ($command.action -eq 'release') { Reply @{ ok = $true }; break }
        if ($command.action -ne 'write') { throw 'INDEX_COMMAND_INVALID' }
        # Decode everything before changing any file.
        $updates = @()
        $seen = @{}
        foreach ($update in @($command.updates)) {
            $index = [int]$update.index
            if ($index -lt 0 -or $index -ge $streams.Count -or $seen.ContainsKey($index)) { throw 'INDEX_COMMAND_INVALID' }
            $seen[$index] = $true
            $bytes = [Convert]::FromBase64String([string]$update.content)
            if ($bytes.Length -gt 268435456) { throw 'INDEX_TOO_LARGE' }
            $updates += @{ index = $index; bytes = $bytes }
        }
        foreach ($update in $updates) {
            $stream = $streams[$update.index]; $stream.Position = 0
            $stream.Write($update.bytes, 0, $update.bytes.Length); $stream.SetLength($update.bytes.Length); $stream.Flush($true)
        }
        Reply @{ ok = $true; written = $updates.Count }
    }
} catch {
    Reply @{ ok = $false; error = '共享会话索引被占用、权限不足或已变化；请稍后重试，无需退出所有 CLI。' }
} finally {
    foreach ($stream in $streams) { $stream.Dispose() }
}
