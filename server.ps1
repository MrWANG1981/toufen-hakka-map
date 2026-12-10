# ============================================================
#  頭份客家文化生活地圖 - 本機伺服器 (Windows PowerShell，免安裝)
#  功能：提供網頁、列出 layers 圖層資料夾、儲存圖例、上傳照片/影片
# ============================================================
# -Preview：模擬 GitHub Pages 線上狀態（停用 /api，只提供靜態檔案）
param([int]$Port = 8642, [switch]$Preview)

$Root      = [IO.Path]::GetFullPath((Split-Path -Parent $MyInvocation.MyCommand.Path))
$LayersDir = Join-Path $Root 'layers'
$DataDir   = Join-Path $Root 'data'
$UploadDir = Join-Path $Root 'uploads'
$Utf8      = New-Object System.Text.UTF8Encoding($false)

foreach ($d in @($LayersDir, $DataDir, $UploadDir)) {
    if (-not [IO.Directory]::Exists($d)) { [IO.Directory]::CreateDirectory($d) | Out-Null }
}
$LegendFile = Join-Path $DataDir 'legends.json'
if (-not [IO.File]::Exists($LegendFile)) {
    [IO.File]::WriteAllText($LegendFile, '{"type":"FeatureCollection","features":[]}', $Utf8)
}

$Mime = @{
    '.html' = 'text/html; charset=utf-8'; '.htm' = 'text/html; charset=utf-8'
    '.js' = 'application/javascript; charset=utf-8'; '.css' = 'text/css; charset=utf-8'
    '.json' = 'application/json; charset=utf-8'; '.geojson' = 'application/json; charset=utf-8'
    '.md' = 'text/plain; charset=utf-8'; '.txt' = 'text/plain; charset=utf-8'
    '.png' = 'image/png'; '.jpg' = 'image/jpeg'; '.jpeg' = 'image/jpeg'; '.gif' = 'image/gif'
    '.webp' = 'image/webp'; '.svg' = 'image/svg+xml'; '.bmp' = 'image/bmp'; '.ico' = 'image/x-icon'
    '.heic' = 'image/heic'; '.avif' = 'image/avif'
    '.mp4' = 'video/mp4'; '.m4v' = 'video/mp4'; '.webm' = 'video/webm'; '.ogg' = 'video/ogg'
    '.ogv' = 'video/ogg'; '.mov' = 'video/quicktime'; '.mp3' = 'audio/mpeg'
}

function Send-Text($res, [string]$text, [string]$type = 'application/json; charset=utf-8', [int]$status = 200) {
    $bytes = $Utf8.GetBytes($text)
    $res.StatusCode = $status
    $res.ContentType = $type
    $res.Headers.Add('Cache-Control', 'no-cache')
    $res.ContentLength64 = $bytes.Length
    $res.OutputStream.Write($bytes, 0, $bytes.Length)
}

function Get-QueryParam([string]$rawUrl, [string]$key) {
    $i = $rawUrl.IndexOf('?')
    if ($i -lt 0) { return $null }
    foreach ($pair in $rawUrl.Substring($i + 1).Split('&')) {
        $kv = $pair.Split('=', 2)
        if ($kv.Count -eq 2 -and $kv[0] -eq $key) { return [Uri]::UnescapeDataString($kv[1].Replace('+', ' ')) }
    }
    return $null
}

function Read-BodyText($req) {
    $sr = New-Object IO.StreamReader($req.InputStream, $Utf8)
    try { return $sr.ReadToEnd() } finally { $sr.Close() }
}

function Send-File($req, $res, [string]$full) {
    $ext = [IO.Path]::GetExtension($full).ToLower()
    $type = $Mime[$ext]; if (-not $type) { $type = 'application/octet-stream' }
    $fs = [IO.File]::Open($full, 'Open', 'Read', 'ReadWrite')
    try {
        $len = $fs.Length; $start = [int64]0; $end = $len - 1
        $res.Headers.Add('Accept-Ranges', 'bytes')
        $range = $req.Headers['Range']
        if ($range -and $len -gt 0 -and ($range -match '^bytes=(\d*)-(\d*)$')) {
            if ($Matches[1] -ne '') {
                $start = [int64]$Matches[1]
                if ($Matches[2] -ne '') { $end = [Math]::Min([int64]$Matches[2], $len - 1) }
            } elseif ($Matches[2] -ne '') {
                $start = [Math]::Max([int64]0, $len - [int64]$Matches[2])
            }
            if ($start -gt $end) {
                $res.StatusCode = 416; $res.Headers.Add('Content-Range', "bytes */$len"); return
            }
            $res.StatusCode = 206
            $res.Headers.Add('Content-Range', "bytes $start-$end/$len")
        } else { $res.StatusCode = 200 }
        $res.ContentType = $type
        if (@('.json', '.geojson', '.html', '.js', '.css') -contains $ext) { $res.Headers.Add('Cache-Control', 'no-cache') }
        $count = [int64]($end - $start + 1)
        $res.ContentLength64 = $count
        if ($req.HttpMethod -eq 'HEAD') { return }
        [void]$fs.Seek($start, 'Begin')
        $buf = New-Object byte[] 65536
        $remaining = $count
        while ($remaining -gt 0) {
            $n = $fs.Read($buf, 0, [int][Math]::Min([int64]$buf.Length, $remaining))
            if ($n -le 0) { break }
            $res.OutputStream.Write($buf, 0, $n)
            $remaining -= $n
        }
    } finally { $fs.Close() }
}

# ---------- 啟動 HttpListener（自動尋找可用連接埠） ----------
$listener = $null
for ($p = $Port; $p -lt $Port + 20; $p++) {
    try {
        $l = New-Object System.Net.HttpListener
        $l.Prefixes.Add("http://localhost:$p/")
        $l.Start()
        $listener = $l; $Port = $p; break
    } catch { }
}
if (-not $listener) { Write-Host '無法啟動伺服器：找不到可用的連接埠。' -ForegroundColor Red; exit 1 }

$Url = "http://localhost:$Port/"
Write-Host ''
Write-Host '  頭份客家文化生活地圖 已啟動' -ForegroundColor Green
Write-Host "  網址：$Url" -ForegroundColor Cyan
Write-Host "  圖層資料夾：$LayersDir"
Write-Host '  關閉此視窗即可停止伺服器。'
Write-Host ''
if (-not $env:TOUFEN_NO_BROWSER) { Start-Process $Url }

while ($listener.IsListening) {
    try { $ctx = $listener.GetContext() } catch { break }
    $req = $ctx.Request; $res = $ctx.Response
    try {
        $raw = $req.RawUrl
        $path = [Uri]::UnescapeDataString($raw.Split('?')[0])
        $method = $req.HttpMethod

        if ($Preview -and $path.StartsWith('/api/')) {
            Send-Text $res '{"ok":false,"error":"preview mode"}' 'application/json; charset=utf-8' 404
        }
        elseif ($path -eq '/api/layers' -and $method -eq 'GET') {
            # 列出 layers 資料夾內所有 .json / .geojson（含子資料夾；檔名以 _ 開頭者略過）
            $items = New-Object System.Collections.ArrayList
            $rootLen = $LayersDir.Length + 1
            $epoch = [datetime]'1970-01-01'
            Get-ChildItem -LiteralPath $LayersDir -Recurse -File |
                Where-Object { ($_.Extension -ieq '.json' -or $_.Extension -ieq '.geojson') -and -not ('\' + $_.FullName.Substring($rootLen)).Contains('\_') } |
                Sort-Object FullName |
                ForEach-Object {
                    [void]$items.Add([pscustomobject]@{
                        path  = $_.FullName.Substring($rootLen).Replace('\', '/')
                        mtime = [int64]($_.LastWriteTimeUtc - $epoch).TotalMilliseconds
                        size  = $_.Length
                    })
                }
            $json = ConvertTo-Json -InputObject @($items.ToArray()) -Compress
            # 同步寫出 layers\_index.json，供 GitHub Pages 等靜態網站（沒有伺服器）讀取圖層清單
            $indexFile = Join-Path $LayersDir '_index.json'
            $old = if ([IO.File]::Exists($indexFile)) { [IO.File]::ReadAllText($indexFile, $Utf8) } else { '' }
            if ($old -ne $json) { [IO.File]::WriteAllText($indexFile, $json, $Utf8) }
            Send-Text $res $json
        }
        elseif ($path -eq '/api/legends' -and $method -eq 'GET') {
            Send-File $req $res $LegendFile
        }
        elseif ($path -eq '/api/legends' -and $method -eq 'POST') {
            $body = Read-BodyText $req
            if (-not $body.TrimStart().StartsWith('{')) {
                Send-Text $res '{"ok":false,"error":"資料格式錯誤"}' 'application/json; charset=utf-8' 400
            } else {
                Copy-Item -LiteralPath $LegendFile -Destination (Join-Path $DataDir 'legends.backup.json') -Force
                [IO.File]::WriteAllText($LegendFile, $body, $Utf8)
                Send-Text $res '{"ok":true}'
            }
        }
        elseif ($path -eq '/api/upload' -and $method -eq 'POST') {
            $ext = [string](Get-QueryParam $raw 'ext')
            $ext = ($ext -replace '[^A-Za-z0-9]', '').ToLower()
            if (-not $ext -or $ext.Length -gt 5) { $ext = 'bin' }
            $name = (Get-Date -Format 'yyyyMMdd_HHmmss') + '_' + [guid]::NewGuid().ToString('N').Substring(0, 8) + '.' + $ext
            $dest = Join-Path $UploadDir $name
            $fs = [IO.File]::Create($dest)
            try { $req.InputStream.CopyTo($fs) } finally { $fs.Close() }
            Write-Host "  已上傳：uploads/$name"
            Send-Text $res ('{"ok":true,"url":"uploads/' + $name + '"}')
        }
        elseif ($path -eq '/api/save-layer' -and $method -eq 'POST') {
            $fname = [string](Get-QueryParam $raw 'name')
            $fname = ($fname -replace '[\\/:*?"<>|]', '_').Trim()
            if (-not $fname) { $fname = 'layer_' + (Get-Date -Format 'yyyyMMdd_HHmmss') }
            if (-not $fname.ToLower().EndsWith('.geojson')) { $fname += '.geojson' }
            $body = Read-BodyText $req
            [IO.File]::WriteAllText((Join-Path $LayersDir $fname), $body, $Utf8)
            Send-Text $res ('{"ok":true,"file":' + (ConvertTo-Json $fname) + '}')
        }
        elseif ($method -eq 'GET' -or $method -eq 'HEAD') {
            $rel = $path.TrimStart('/')
            if ($rel -eq '') { $rel = 'index.html' }
            $full = [IO.Path]::GetFullPath((Join-Path $Root $rel))
            if (-not $full.StartsWith($Root + '\', [StringComparison]::OrdinalIgnoreCase)) {
                Send-Text $res 'Forbidden' 'text/plain; charset=utf-8' 403
            } elseif ([IO.File]::Exists($full)) {
                Send-File $req $res $full
            } else {
                Send-Text $res ('找不到檔案：' + $rel) 'text/plain; charset=utf-8' 404
            }
        }
        else {
            Send-Text $res '{"ok":false,"error":"Method not allowed"}' 'application/json; charset=utf-8' 405
        }
    } catch {
        Write-Host ('  錯誤：' + $_.Exception.Message) -ForegroundColor Yellow
        try { Send-Text $res ('{"ok":false,"error":' + (ConvertTo-Json ([string]$_.Exception.Message)) + '}') 'application/json; charset=utf-8' 500 } catch { }
    } finally {
        try { $res.Close() } catch { }
    }
}
